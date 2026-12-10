import type { Contribution, ContributionStatus } from '../domain/contributions.js';
import type { TimePosition } from '../domain/pagination.js';

/** Which of a member's contributions to list: newest first, from after `before`. */
export interface ContributionQuery {
  /** Only those in this status; all of them when null. */
  readonly status: ContributionStatus | null;
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** What Troupe asked each member for, to fund a cost (#43). */
export interface ContributionRepository {
  /** Only in a unit of work. */
  insert(contribution: Contribution): Promise<void>;
  /** Only in a unit of work. */
  update(contribution: Contribution): Promise<void>;
  get(id: string, options?: { readonly forUpdate?: boolean }): Promise<Contribution | null>;
  /**
   * A cost's contributions in the order Troupe asked for them, which is the order of its shares;
   * locked, in a unit, with `forUpdate`.
   */
  ofCost(costId: string, options?: { readonly forUpdate?: boolean }): Promise<Contribution[]>;
  /** A member's own, newest first: up to one more than `limit`, to tell whether more follow. */
  ofUser(userId: string, query: ContributionQuery): Promise<Contribution[]>;
  /** Those still asked for, across projects, oldest first: what the reminder sweep reads. */
  requested(limit: number): Promise<Contribution[]>;
  /**
   * Paid shares of released costs whose money hasn't gone to the buyer yet, across projects,
   * oldest first (#44): what the cost sweep sends again.
   */
  awaitingRelease(limit: number): Promise<Contribution[]>;
}

/** Oldest first, then by id: the order Troupe asked. */
export function oldestContributionsFirst(a: Contribution, b: Contribution): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Newest first, then by id. */
export function newestContributionsFirst(a: Contribution, b: Contribution): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
