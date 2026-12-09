import { NotFound, Validation } from '../domain/errors.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import {
  canSeeProfile,
  checkHandle,
  type CreatorProfile,
  creatorProfileOf,
  type CreatorSummary,
  creatorSummaryOf,
  type HandleRefusal,
  isDiscoverable,
  normalizeHandle,
  normalizeSearchQuery,
  parseProfileChanges,
  parseSocialLinks,
  type ProfileChanges,
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_MIN_LENGTH,
  type SocialLink,
} from '../domain/profiles.js';
import type { Actor, User } from '../domain/users.js';
import { assertVersion, nextVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { handleTaken, type SearchPosition, type UserRepository } from '../repositories/users.js';

export interface ProfileServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserRepository;
  /** Who shares a project with whom, which decides who sees whose profile (#89). */
  readonly memberships: MembershipRepository;
  /** Who is applying to whose project, which lets owners see their applicants' profiles (#93). */
  readonly applications: ApplicationRepository;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** The signed-in user's own record: the account, the profile and its links. */
export interface OwnProfile {
  readonly user: User;
  readonly socialLinks: readonly SocialLink[];
}

/** Whether the signed-in user could take a handle, and if not, why. */
export interface HandleAvailability {
  /** The handle as it would be stored. */
  readonly handle: string;
  readonly available: boolean;
  readonly reason: 'available' | 'yours' | 'taken' | HandleRefusal;
  /** What to tell the creator, when there is something to tell. */
  readonly detail: string | null;
}

/** Who holds a handle, as an exact lookup shows them: nothing else about them (#89). */
export interface HandleLookup {
  readonly handle: string;
  readonly displayName: string;
}

export interface SearchInput {
  readonly query: string;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function accountGone(): NotFound {
  return new NotFound('user_not_found', 'This account no longer exists.');
}

function creatorNotFound(): NotFound {
  return new NotFound('creator_not_found', 'No creator has that handle.');
}

/** The user with the changes applied. Setting a display name here stops Clerk replacing it. */
function withChanges(user: User, changes: ProfileChanges): User {
  return {
    ...user,
    ...(changes.displayName === undefined
      ? {}
      : { displayName: changes.displayName, displayNameChosen: true }),
    ...(changes.handle === undefined ? {} : { handle: changes.handle }),
    ...(changes.bio === undefined ? {} : { bio: changes.bio }),
    ...(changes.niches === undefined ? {} : { niches: changes.niches }),
    ...(changes.timezone === undefined ? {} : { timezone: changes.timezone }),
  };
}

/** A search cursor's values: the rank and handle of the last creator on the previous page. */
function searchPosition(values: readonly CursorValue[]): SearchPosition {
  const [rank, handle] = values;
  if (values.length !== 2 || typeof rank !== 'number' || typeof handle !== 'string') {
    throw invalidCursor();
  }
  if (!Number.isInteger(rank) || rank < 0 || rank > 2) throw invalidCursor();
  return { rank, handle };
}

/**
 * Creator profiles (#12): the signed-in user's own profile and links, handle checks, and finding
 * other creators. Other creators only ever see public fields (`CreatorProfile`), never the email,
 * and only of people they may see (#89): themselves, and whoever they share a current project
 * with. Troupe has no open directory of people.
 */
export class ProfileService {
  readonly #deps: ProfileServiceDeps;

  constructor(deps: ProfileServiceDeps) {
    this.#deps = deps;
  }

  /** The actor's own record, with their links. */
  async me(actor: Actor): Promise<OwnProfile> {
    const { users } = this.#deps;
    const user = await users.get(actor.userId);
    if (user === null || user.deletedAt !== null) throw accountGone();
    return { user, socialLinks: await users.socialLinks(user.id) };
  }

  /**
   * Changes the actor's profile, as of the version they last loaded. A new handle releases the
   * old one at once.
   *
   * @throws Validation `profile_invalid` with field errors, before anything is loaded
   * @throws PreconditionFailed `stale_version` when the profile changed since `expectedVersion`
   * @throws Conflict `handle_taken`
   */
  async updateProfile(
    actor: Actor,
    expectedVersion: number,
    input: ProfileChanges,
  ): Promise<OwnProfile> {
    const changes = parseProfileChanges(input);
    const { unitOfWork, users, clock, logger } = this.#deps;
    const profile = await unitOfWork.run(async () => {
      const user = await this.#lockOwn(actor, expectedVersion);
      if (changes.handle !== undefined && changes.handle !== user.handle) {
        // The unique index decides races; this answers the common case without an aborted write.
        const holder = await users.getByHandle(changes.handle);
        if (holder !== null && holder.id !== user.id) throw handleTaken(changes.handle);
      }
      const updated: User = {
        ...withChanges(user, changes),
        updatedAt: clock.now(),
        version: nextVersion(user.version),
      };
      await users.saveProfile(updated);
      return { user: updated, socialLinks: await users.socialLinks(user.id) };
    });
    // Which fields changed, never their values.
    logger.info({ userId: actor.userId, fields: Object.keys(changes) }, 'profile updated');
    return profile;
  }

  /**
   * Replaces the actor's links with these, in this order, as of the version they last loaded.
   *
   * @throws Validation `social_links_invalid` with field errors at `links.<index>.url`
   * @throws PreconditionFailed `stale_version`
   */
  async replaceSocialLinks(
    actor: Actor,
    expectedVersion: number,
    input: readonly SocialLink[],
  ): Promise<OwnProfile> {
    const links = parseSocialLinks(input);
    const { unitOfWork, users, clock, logger } = this.#deps;
    const profile = await unitOfWork.run(async () => {
      const user = await this.#lockOwn(actor, expectedVersion);
      await users.replaceSocialLinks(user.id, links);
      const updated: User = { ...user, updatedAt: clock.now(), version: nextVersion(user.version) };
      await users.saveProfile(updated);
      return { user: updated, socialLinks: links };
    });
    logger.info({ userId: actor.userId, links: links.length }, 'social links replaced');
    return profile;
  }

  /** Whether the actor could take this handle: for checking as they type. */
  async handleAvailability(actor: Actor, input: string): Promise<HandleAvailability> {
    const check = checkHandle(input);
    if (!check.ok) {
      return {
        handle: check.handle,
        available: false,
        reason: check.reason,
        detail: check.message,
      };
    }
    const { handle } = check;
    const holder = await this.#deps.users.getByHandle(handle);
    if (holder === null) return { handle, available: true, reason: 'available', detail: null };
    if (holder.id === actor.userId) {
      return { handle, available: true, reason: 'yours', detail: 'This is your handle.' };
    }
    return { handle, available: false, reason: 'taken', detail: 'That handle is taken.' };
  }

  /**
   * A creator's public profile, when the actor may see it (#89): their own, that of someone they
   * share a current project with, or that of someone with an open application to a project they
   * own (#93).
   *
   * @throws NotFound `creator_not_found` for anyone else, exactly as for a handle nobody holds (or
   *   a deleted creator's), so a hidden profile never shows that it exists
   */
  async creator(actor: Actor, handleInput: string): Promise<CreatorProfile> {
    const { users, memberships, applications } = this.#deps;
    const handle = normalizeHandle(handleInput);
    const person = handle === '' ? null : await users.getByHandle(handle);
    if (person === null || !isDiscoverable(person)) throw creatorNotFound();
    const someoneElse = person.id !== actor.userId;
    const shareProject = someoneElse && (await memberships.shareProject(actor.userId, person.id));
    const reviewsApplication =
      someoneElse && !shareProject && (await applications.reviewing(actor.userId, person.id));
    if (!canSeeProfile({ viewerId: actor.userId, person, shareProject, reviewsApplication })) {
      throw creatorNotFound();
    }
    return creatorProfileOf(person, await users.socialLinks(person.id));
  }

  /**
   * Who holds exactly this handle: the handle and name, nothing else, so that someone can invite a
   * person they already know (#15, #89). Only the exact handle matches, so it lists nobody.
   *
   * @throws NotFound `creator_not_found` for a handle nobody holds, or a deleted creator's
   */
  async lookupHandle(handleInput: string): Promise<HandleLookup> {
    const handle = normalizeHandle(handleInput);
    const person = handle === '' ? null : await this.#deps.users.getByHandle(handle);
    if (person === null || !isDiscoverable(person)) throw creatorNotFound();
    return { handle: person.handle, displayName: person.displayName };
  }

  /**
   * Creators whose handle or name contains the query: the exact handle first, then handles that
   * start with it, then the rest, each by handle. Only creators with a handle are found, and only
   * the actor and people who share a current project with them: there is no open directory (#89).
   *
   * @throws Validation `search_query_invalid` for a query under 2 or over 50 characters
   * @throws Validation `invalid_cursor`
   */
  async search(actor: Actor, input: SearchInput): Promise<Page<CreatorSummary>> {
    const query = normalizeSearchQuery(input.query);
    const length = [...query].length;
    if (length < SEARCH_QUERY_MIN_LENGTH || length > SEARCH_QUERY_MAX_LENGTH) {
      const message = `Search for ${SEARCH_QUERY_MIN_LENGTH} to ${SEARCH_QUERY_MAX_LENGTH} characters.`;
      throw new Validation('search_query_invalid', message, [
        { path: 'query', code: 'search_query_invalid', message },
      ]);
    }
    const page = pageRequest(input);
    const after = page.after === null ? null : searchPosition(page.after);
    const matches = await this.#deps.users.searchCreators(actor.userId, query, after, page.limit);
    const result = toPage(matches, page.limit, (match) => [match.rank, match.user.handle]);
    return {
      items: result.items.map((match) => creatorSummaryOf(match.user)),
      nextCursor: result.nextCursor,
    };
  }

  async #lockOwn(actor: Actor, expectedVersion: number): Promise<User> {
    const user = await this.#deps.users.getForUpdate(actor.userId);
    if (user === null || user.deletedAt !== null) throw accountGone();
    assertVersion(user.version, expectedVersion, 'profile');
    return user;
  }
}
