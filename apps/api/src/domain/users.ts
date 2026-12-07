import { nextVersion } from './versioning.js';

/**
 * A creator using Troupe. Clerk owns sign-in; Troupe keeps this record, keyed by Clerk's user id,
 * so memberships, tasks and money point at a stable id that outlives a deleted Clerk account.
 */
export interface User {
  readonly id: string;
  /** Clerk's user id (`user_…`), or `dev_…` for development sign-in. */
  readonly clerkUserId: string;
  /** The primary email address, if the account has one. */
  readonly email: string | null;
  /** Only a verified email may match an email invitation. */
  readonly emailVerified: boolean;
  readonly displayName: string;
  /**
   * The creator chose their display name in Troupe (#12): Clerk's name no longer replaces it.
   * Until then the name follows Clerk.
   */
  readonly displayNameChosen: boolean;
  /** Unique (case aside), chosen by the creator; others find and invite them by it (#12). */
  readonly handle: string | null;
  readonly avatarUrl: string | null;
  /** A few lines about the creator, up to 500 characters (#12). */
  readonly bio: string | null;
  /** Up to 10 lowercase tags, such as `fitness` or `personal finance` (#12). */
  readonly niches: readonly string[];
  /** IANA time zone, for due dates and briefs. */
  readonly timezone: string;
  /** Set when the account was deleted: the user is anonymized and can no longer sign in. */
  readonly deletedAt: Date | null;
  /**
   * When Clerk last changed this user, as of the newest change Troupe applied. An older change
   * arriving late is ignored (#11).
   */
  readonly clerkUpdatedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/** How the actor reached Troupe: the web app, or their own Claude Code through MCP (#27). */
export const ACTOR_CHANNELS = ['web', 'claude_code'] as const;
export type ActorChannel = (typeof ACTOR_CHANNELS)[number];

/** Who is acting on a request: every service call that changes something takes one. */
export interface Actor {
  readonly userId: string;
  readonly via: ActorChannel;
  /**
   * The one project an agent token limited to it may reach (#26): every other project is not
   * found for it. Absent in the web app, and for tokens that reach all of their person's projects.
   */
  readonly projectId?: string;
}

/** Whether the actor may reach the project at all, before any membership or role is asked. */
export function reaches(actor: Actor, projectId: string): boolean {
  return actor.projectId === undefined || actor.projectId === projectId;
}

export const DEFAULT_TIMEZONE = 'UTC';
/** The name a deleted account shows wherever it still appears. */
export const DELETED_USER_NAME = 'Deleted user';
export const MAX_DISPLAY_NAME_LENGTH = 80;

export interface NameParts {
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly username: string | null;
  readonly email: string | null;
}

/**
 * The name to show for a new user: first and last name, else the username, else the part of the
 * email before the @, else `Creator`. Trimmed, with runs of whitespace collapsed, and cut to
 * `MAX_DISPLAY_NAME_LENGTH` characters.
 */
export function displayNameFrom(parts: NameParts): string {
  const candidates = [
    [parts.firstName, parts.lastName].filter(Boolean).join(' '),
    parts.username ?? '',
    parts.email?.split('@')[0] ?? '',
  ];
  const name = candidates.map((candidate) => candidate.replace(/\s+/g, ' ').trim()).find(Boolean);
  return [...(name ?? 'Creator')].slice(0, MAX_DISPLAY_NAME_LENGTH).join('');
}

/**
 * The user with everything that identifies them removed: email, name, picture, bio, niches and
 * handle (which someone else may then take). The id stays, so projects, tasks and payouts still
 * point at it. Social links are deleted with it.
 */
export function anonymizeUser(user: User, at: Date): User {
  return {
    ...user,
    ...ANONYMIZED,
    deletedAt: at,
    updatedAt: at,
    version: nextVersion(user.version),
  };
}

/** What anonymizing sets: everything that could identify the person. */
export const ANONYMIZED = {
  email: null,
  emailVerified: false,
  displayName: DELETED_USER_NAME,
  handle: null,
  avatarUrl: null,
  bio: null,
  niches: [],
} as const satisfies Partial<User>;
