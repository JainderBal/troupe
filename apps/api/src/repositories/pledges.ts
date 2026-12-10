import type { Pledge, PledgeTotals } from '../domain/campaigns.js';

/** Backers' pledges (#97). */
export interface PledgeRepository {
  /** Keeps a new pledge. Only in a unit of work. */
  insert(pledge: Pledge): Promise<void>;
  /** Saves a pledge's status, and what Stripe saved for it. Only in a unit of work. */
  update(pledge: Pledge): Promise<void>;
  /** The pledge; null when there is none by that id. */
  get(pledgeId: string): Promise<Pledge | null>;
  /** The pledge a Checkout is for; null for none. With `forUpdate`, locks it. */
  byCheckoutSession(
    sessionId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Pledge | null>;
  /** The pledge a backer's link opens, by the link's hash; null for none. With `forUpdate`, locks it. */
  byLinkHash(hash: string, options?: { readonly forUpdate?: boolean }): Promise<Pledge | null>;
  /** What the campaign's active pledges add up to, all of them, per reward and per ref code. */
  totals(campaignId: string): Promise<PledgeTotals>;
  /** How many pledges hold each of the campaign's rewards at `at` (`holdsReward`), by reward. */
  held(campaignId: string, at: Date): Promise<ReadonlyMap<string, number>>;
  /** How many active pledges a ref code brought to the project's campaign (#52). */
  countReferred(projectId: string, refCode: string): Promise<number>;
}
