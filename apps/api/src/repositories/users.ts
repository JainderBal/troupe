import { Conflict } from '../domain/errors.js';
import type { SocialLink } from '../domain/profiles.js';
import type { User } from '../domain/users.js';

export interface NewUser {
  readonly id: string;
  readonly clerkUserId: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly timezone: string;
  readonly clerkUpdatedAt: Date | null;
  readonly createdAt: Date;
}

/** A newer state of a user's Clerk profile. */
export interface ClerkProfileChange {
  readonly clerkUserId: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  /** Clerk's `updated_at` for this state: changes are applied in this order. */
  readonly clerkUpdatedAt: Date;
}

/** What `applyClerkChange` did. */
export type ClerkChangeOutcome =
  /** The user was unknown and was created. */
  | 'created'
  | 'updated'
  /** Older than (or as old as) the last change applied, or the user is deleted: nothing changed. */
  | 'ignored';

/** What `anonymize` did. */
export type AnonymizeOutcome =
  | { readonly outcome: 'anonymized'; readonly user: User }
  /** The user was unknown: an anonymized placeholder now keeps a late change from creating them. */
  | { readonly outcome: 'placeholder' }
  | { readonly outcome: 'already_deleted' };

/** Where a search page starts: after the creator with this rank and handle. */
export interface SearchPosition {
  readonly rank: number;
  readonly handle: string;
}

/** A creator found by a search, with their rank (see `searchRank`). */
export interface CreatorMatch {
  readonly user: User & { readonly handle: string };
  readonly rank: number;
}

export interface UserRepository {
  get(id: string): Promise<User | null>;
  /** Loads and locks the user until the unit ends. Only inside `uow.run`. */
  /** The users with these ids that exist, in no particular order. */
  getMany(ids: readonly string[]): Promise<User[]>;
  getForUpdate(id: string): Promise<User | null>;
  getByClerkUserId(clerkUserId: string): Promise<User | null>;
  /** The user holding this handle (as `normalizeHandle` returns it), if any. */
  getByHandle(handle: string): Promise<User | null>;
  /**
   * Stores a new user unless one with the same Clerk id exists, and returns the stored user
   * either way, so two first requests from one person create one user.
   */
  provision(user: NewUser): Promise<User>;
  /**
   * Applies a Clerk profile change in one atomic step: creates the user (from `create`) if unknown,
   * updates them if the change is newer than the last one applied, and otherwise does nothing.
   * A deleted user is never changed or brought back.
   */
  applyClerkChange(
    change: ClerkProfileChange,
    create: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<ClerkChangeOutcome>;
  /**
   * Anonymizes the user with this Clerk id (see `anonymizeUser`), or stores an anonymized
   * placeholder (with `placeholder.id`) when the user is unknown.
   */
  anonymize(
    clerkUserId: string,
    placeholder: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<AnonymizeOutcome>;
  /**
   * Saves the profile of a user loaded with `getForUpdate`: display name (and whether it was
   * chosen), handle, bio, niches, time zone, `updatedAt` and `version`.
   *
   * @throws Conflict `handle_taken` when another user holds the handle
   */
  saveProfile(user: User): Promise<void>;
  /** The user's links, in the order they show. */
  socialLinks(userId: string): Promise<SocialLink[]>;
  /** Replaces all of the user's links with these, in this order. Only inside `uow.run`. */
  replaceSocialLinks(userId: string, links: readonly SocialLink[]): Promise<void>;
  /**
   * Discoverable creators (see `isDiscoverable`) matching a normalized query, by rank then handle,
   * after `after`: up to `limit + 1`, so the caller can tell whether another page exists. Only the
   * viewer and people who share a current project with them are found (#89).
   */
  searchCreators(
    viewerId: string,
    query: string,
    after: SearchPosition | null,
    limit: number,
  ): Promise<CreatorMatch[]>;
}

/** The error for a handle someone else holds. */
export function handleTaken(handle: string | null): Conflict {
  return new Conflict('handle_taken', 'That handle is taken. Pick another.', {
    details: { handle },
  });
}
