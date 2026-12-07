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

export interface UserRepository {
  get(id: string): Promise<User | null>;
  getByClerkUserId(clerkUserId: string): Promise<User | null>;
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
}
