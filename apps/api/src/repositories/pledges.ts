import type { Pledge, PledgeStatus, PledgeTotals } from '../domain/campaigns.js';
import type { OwedRefund } from '../domain/collection.js';

/** A pledge whose collection a job should finish (#98): charge it, or refund it. */
export interface UnfinishedPledge {
  readonly pledgeId: string;
  readonly work: 'charge' | 'refund';
}

/** Backers' pledges (#97). */
export interface PledgeRepository {
  /** Keeps a new pledge. Only in a unit of work. */
  insert(pledge: Pledge): Promise<void>;
  /** Saves a pledge's status, and what Stripe saved for it. Only in a unit of work. */
  update(pledge: Pledge): Promise<void>;
  /** The pledge; null when there is none by that id. With `forUpdate`, locks it. */
  get(pledgeId: string, options?: { readonly forUpdate?: boolean }): Promise<Pledge | null>;
  /** The campaign's pledges in any of `statuses`, the oldest first. */
  listByStatus(campaignId: string, statuses: readonly PledgeStatus[]): Promise<Pledge[]>;
  /**
   * Pledges whose collection isn't finished (#98), the oldest first, at most `limit`: those still
   * to charge (active or charging) in a campaign that collects or is funded, and paid ones in a
   * campaign that failed after collecting, or was cancelled with its project (#99), which are due
   * their refund.
   */
  unfinished(limit: number): Promise<UnfinishedPledge[]>;
  /**
   * The project's paid pledges still due their refund (#99), each with its payment as the ledger
   * recorded it, by pledge id: their campaign failed after collecting, or was cancelled with the
   * project. A pledge whose payment is disputed is left out: the backer's bank settles it.
   */
  owedRefunds(projectId: string): Promise<OwedRefund[]>;
  /** The pledge a payment-mode Checkout is for; null for none. With `forUpdate`, locks it. */
  byPayCheckoutSession(
    sessionId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Pledge | null>;
  /** The pledge a Checkout is for; null for none. With `forUpdate`, locks it. */
  byCheckoutSession(
    sessionId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Pledge | null>;
  /** The pledge a backer's link opens, by the link's hash; null for none. With `forUpdate`, locks it. */
  byLinkHash(hash: string, options?: { readonly forUpdate?: boolean }): Promise<Pledge | null>;
  /**
   * What the campaign's standing pledges add up to (`STANDING_STATUSES`), all of them, per reward
   * and per ref code, and what its paid ones collected.
   */
  totals(campaignId: string): Promise<PledgeTotals>;
  /** How many pledges hold each of the campaign's rewards at `at` (`holdsReward`), by reward. */
  held(campaignId: string, at: Date): Promise<ReadonlyMap<string, number>>;
  /** How many standing pledges a ref code brought to the project's campaign (#52). */
  countReferred(projectId: string, refCode: string): Promise<number>;
  /**
   * Forgets the email of every pledge never charged (`UNCHARGED_PLEDGE_STATUSES`) whose campaign
   * ended before `endedBefore`, and returns how many (#58).
   */
  forgetUnchargedEmails(endedBefore: Date): Promise<number>;
  /** Every pledge made with the address, trimmed and in lowercase, the oldest first (#58). */
  listByEmail(email: string): Promise<Pledge[]>;
  /** For the ops status (#59): how many pledges, across campaigns, are in `status`. */
  countWithStatus(status: PledgeStatus): Promise<number>;
}
