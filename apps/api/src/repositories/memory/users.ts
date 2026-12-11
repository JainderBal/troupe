import { DRAWN_AVATAR_PREFIX } from '../../domain/profiles.js';
import { NotFound } from '../../domain/errors.js';
import { isDiscoverable, type SocialLink, searchRank } from '../../domain/profiles.js';
import type { Membership } from '../../domain/projects.js';
import { ANONYMIZED, anonymizeUser, type User } from '../../domain/users.js';
import { FIRST_VERSION, nextVersion } from '../../domain/versioning.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import {
  type AnonymizeOutcome,
  type ClerkChangeOutcome,
  type ClerkProfileChange,
  type CreatorMatch,
  handleTaken,
  type NewUser,
  type SearchPosition,
  type UserRepository,
} from '../users.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

/** What a new user starts with besides what they are created from. */
const PROFILE_DEFAULTS = {
  displayNameChosen: false,
  handle: null,
  bio: null,
  niches: [],
} as const satisfies Partial<User>;

/** One user's links, stored as one row keyed by the user id. */
interface SocialLinksRow {
  readonly id: string;
  readonly links: readonly SocialLink[];
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export class MemoryUserRepository implements UserRepository {
  readonly #rows: MemoryTable<User>;
  readonly #links: MemoryTable<SocialLinksRow>;
  /** Project memberships, to find only people who share a project with the viewer (#89). */
  readonly #memberships: MemoryTable<Membership>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, 'users');
    this.#links = new MemoryTable(store, 'social_links');
    this.#memberships = new MemoryTable(store, 'project_members');
    this.#uow = uow;
  }

  get(id: string): Promise<User | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  getMany(ids: readonly string[]): Promise<User[]> {
    return Promise.resolve(
      [...new Set(ids)].flatMap((id) => {
        const user = this.#rows.get(id);
        return user === null ? [] : [user];
      }),
    );
  }

  getForUpdate(id: string): Promise<User | null> {
    // Units run one at a time, so holding the unit is holding the lock.
    if (!this.#uow.isActive()) return Promise.reject(new UnitOfWorkRequiredError('getForUpdate'));
    return this.get(id);
  }

  getByClerkUserId(clerkUserId: string): Promise<User | null> {
    return Promise.resolve(this.#byClerkUserId(clerkUserId));
  }

  getByHandle(handle: string): Promise<User | null> {
    const wanted = handle.toLowerCase();
    return Promise.resolve(
      this.#rows.all().find((user) => user.handle?.toLowerCase() === wanted) ?? null,
    );
  }

  provision(user: NewUser): Promise<User> {
    const existing = this.#byClerkUserId(user.clerkUserId);
    if (existing) return Promise.resolve(existing);
    const stored: User = {
      ...user,
      ...PROFILE_DEFAULTS,
      deletedAt: null,
      updatedAt: user.createdAt,
      version: FIRST_VERSION,
    };
    this.#rows.insert(stored);
    return Promise.resolve(structuredClone(stored));
  }

  applyClerkChange(
    change: ClerkProfileChange,
    create: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<ClerkChangeOutcome> {
    const { clerkUserId, ...fields } = change;
    const existing = this.#byClerkUserId(clerkUserId);
    if (!existing) {
      this.#rows.insert({
        id: create.id,
        clerkUserId,
        ...fields,
        ...PROFILE_DEFAULTS,
        timezone: create.timezone,
        deletedAt: null,
        createdAt: create.at,
        updatedAt: create.at,
        version: FIRST_VERSION,
      });
      return Promise.resolve('created');
    }
    const stale =
      existing.clerkUpdatedAt !== null &&
      existing.clerkUpdatedAt.getTime() >= change.clerkUpdatedAt.getTime();
    if (existing.deletedAt !== null || stale) return Promise.resolve('ignored');
    this.#rows.update({
      ...existing,
      ...fields,
      // A name the creator chose in Troupe stays.
      displayName: existing.displayNameChosen ? existing.displayName : fields.displayName,
      // So does a drawn avatar the creator picked.
      avatarUrl: existing.avatarUrl?.startsWith(DRAWN_AVATAR_PREFIX)
        ? existing.avatarUrl
        : fields.avatarUrl,
      updatedAt: create.at,
      version: nextVersion(existing.version),
    });
    return Promise.resolve('updated');
  }

  anonymize(
    clerkUserId: string,
    placeholder: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<AnonymizeOutcome> {
    const existing = this.#byClerkUserId(clerkUserId);
    if (!existing) {
      this.#rows.insert({
        id: placeholder.id,
        clerkUserId,
        ...PROFILE_DEFAULTS,
        ...ANONYMIZED,
        timezone: placeholder.timezone,
        deletedAt: placeholder.at,
        clerkUpdatedAt: null,
        createdAt: placeholder.at,
        updatedAt: placeholder.at,
        version: FIRST_VERSION,
      });
      return Promise.resolve({ outcome: 'placeholder' });
    }
    if (existing.deletedAt !== null) return Promise.resolve({ outcome: 'already_deleted' });
    const user = anonymizeUser(existing, placeholder.at);
    this.#rows.update(user);
    this.#links.update({ id: user.id, links: [] });
    return Promise.resolve({ outcome: 'anonymized', user });
  }

  saveProfile(user: User): Promise<void> {
    const stored = this.#rows.get(user.id);
    if (!stored) return Promise.reject(new NotFound('user_not_found', 'No such user.'));
    const handle = user.handle?.toLowerCase() ?? null;
    const taken =
      handle !== null &&
      this.#rows
        .all()
        .some((other) => other.id !== user.id && other.handle?.toLowerCase() === handle);
    if (taken) return Promise.reject(handleTaken(user.handle));
    this.#rows.update({
      ...stored,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      displayNameChosen: user.displayNameChosen,
      handle: user.handle,
      bio: user.bio,
      niches: user.niches,
      timezone: user.timezone,
      updatedAt: user.updatedAt,
      version: user.version,
    });
    return Promise.resolve();
  }

  socialLinks(userId: string): Promise<SocialLink[]> {
    return Promise.resolve([...(this.#links.get(userId)?.links ?? [])]);
  }

  replaceSocialLinks(userId: string, links: readonly SocialLink[]): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('replaceSocialLinks'));
    }
    const row = { id: userId, links };
    if (!this.#links.update(row)) this.#links.insert(row);
    return Promise.resolve();
  }

  searchCreators(
    viewerId: string,
    query: string,
    after: SearchPosition | null,
    limit: number,
  ): Promise<CreatorMatch[]> {
    const visible = this.#visibleTo(viewerId);
    const matches = this.#rows
      .all()
      .filter(isDiscoverable)
      .filter((user) => visible.has(user.id))
      .flatMap((user) => {
        const rank = searchRank(user, query);
        return rank === null ? [] : [{ user, rank }];
      })
      .filter(
        ({ user, rank }) =>
          after === null ||
          rank > after.rank ||
          (rank === after.rank && compareText(user.handle, after.handle) > 0),
      )
      .sort((a, b) => a.rank - b.rank || compareText(a.user.handle, b.user.handle));
    return Promise.resolve(matches.slice(0, limit + 1));
  }

  /** The viewer and everyone who shares a current project with them. */
  #visibleTo(viewerId: string): Set<string> {
    const current = this.#memberships.all().filter((membership) => membership.leftAt === null);
    const projects = new Set(
      current
        .filter((membership) => membership.userId === viewerId)
        .map((membership) => membership.projectId),
    );
    return new Set([
      viewerId,
      ...current
        .filter((membership) => projects.has(membership.projectId))
        .map((membership) => membership.userId),
    ]);
  }

  #byClerkUserId(clerkUserId: string): User | null {
    return this.#rows.all().find((user) => user.clerkUserId === clerkUserId) ?? null;
  }
}
