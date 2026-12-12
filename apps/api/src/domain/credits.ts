import { NotFound } from './errors.js';
import type { Membership } from './projects.js';
import type { Terms } from './terms.js';
import { localTime } from './timezones.js';

/**
 * Credits (#101). Every project a member ships counts for them, whether their role paid a share,
 * a fixed amount or credit only. When a project is completed (#17), everyone still working in it
 * gets a credit, and so does anyone who left after one of their parts was approved (#34). A
 * credit keeps the project's title and the member's role as they were, and the day it was
 * released; the backers (#97) and buyers (#38) their link brought are counted from the ledger
 * whenever it is shown, so later sales count. It shows counts, never money.
 *
 * Credits show on profiles, to whoever may see the profile (#89). A member hides any of their
 * own; a hidden credit is shown to them alone.
 */
export interface Credit {
  readonly id: string;
  readonly userId: string;
  readonly projectId: string;
  /** The project's title when it was completed. */
  readonly projectTitle: string;
  /** The open role they were picked for (#91), as it was called then; or what they were. */
  readonly roleTitle: string;
  /** The agreed release date (#95), or the day the project was completed in its time zone. */
  readonly releasedOn: string;
  /** Their referral code in the project (#14): the backers and buyers it brought count. */
  readonly refCode: string;
  /** Shown to its member alone. */
  readonly hidden: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** A credit as shown: what the member's link brought, counted now. */
export interface CreditView {
  readonly credit: Credit;
  /** Backers whose pledge was charged (#98). */
  readonly backers: number;
  /** Buyers of what the project sold (#38). */
  readonly buyers: number;
  /**
   * The project's page with the member's own link (#194), while the page is open; null once it
   * closes. A visitor who backs or buys from it counts toward this credit.
   */
  readonly pageUrl: string | null;
}

/** What an owner who wasn't picked for an open role is credited as. */
export const ORGANIZER_TITLE = 'Organizer';
/** What a member who wasn't picked for an open role, such as someone invited, is credited as. */
export const MEMBER_TITLE = 'Member';

export function creditNotFound(): NotFound {
  return new NotFound('credit_not_found', 'Credit not found.');
}

/** Someone who was ever in the project, as completing it decides on their credit. */
export interface CreditCandidate {
  readonly membership: Pick<Membership, 'role' | 'leftAt'>;
  /** Whether their account was deleted (§13). */
  readonly deleted: boolean;
  /** Whether one of their parts was approved (#34). */
  readonly approvedPart: boolean;
}

/**
 * Whether completing the project credits them: owners and members still in it, and whoever left
 * after one of their parts was approved. Someone still joining never agreed the terms or worked in
 * it, and a deleted account keeps nothing.
 */
export function earnsCredit({ membership, deleted, approvedPart }: CreditCandidate): boolean {
  if (deleted) return false;
  if (membership.leftAt !== null) return approvedPart;
  return membership.role !== 'joining';
}

/**
 * What a member is credited as: the open role they were picked for, by the title it has when the
 * project is completed; otherwise Organizer for an owner, and Member for anyone else, such as
 * someone invited.
 *
 * @param roleTitles the project's open roles' titles, by id
 */
export function creditRoleTitle(
  membership: Pick<Membership, 'role' | 'roleId'>,
  roleTitles: ReadonlyMap<string, string>,
): string {
  const picked = membership.roleId === null ? undefined : roleTitles.get(membership.roleId);
  if (picked !== undefined) return picked;
  return membership.role === 'owner' ? ORGANIZER_TITLE : MEMBER_TITLE;
}

/**
 * The day a project counts as released: the release date its terms agreed, or else the day it was
 * completed, in its time zone (in UTC for one that isn't known).
 */
export function creditReleasedOn(
  terms: Pick<Terms, 'releaseDate'> | null,
  completedAt: Date,
  timezone: string,
): string {
  const agreed = terms?.releaseDate ?? null;
  if (agreed !== null) return agreed;
  try {
    return localTime(completedAt, timezone).day;
  } catch {
    return completedAt.toISOString().slice(0, 10);
  }
}

/** A new credit, shown until its member hides it. */
export function newCredit(
  credit: Omit<Credit, 'hidden' | 'createdAt' | 'updatedAt'>,
  at: Date,
): Credit {
  return { ...credit, hidden: false, createdAt: at, updatedAt: at };
}

/** Hidden or shown again by its member; the same choice again changes nothing. */
export function shownCredit(credit: Credit, hidden: boolean, at: Date): Credit {
  return credit.hidden === hidden ? credit : { ...credit, hidden, updatedAt: at };
}
