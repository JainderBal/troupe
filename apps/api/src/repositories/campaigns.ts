import type { Campaign, Reward } from '../domain/campaigns.js';

/** Projects' campaigns (#97), at most one each, with their rewards. */
export interface CampaignRepository {
  /**
   * The project's campaign; null when it has none. With `forUpdate`, locks it until the unit ends,
   * so that pledges for it take turns, and none overshoots a reward's limit.
   */
  byProject(
    projectId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Campaign | null>;
  /** The campaign; null when there is none by that id. With `forUpdate`, locks it. */
  get(campaignId: string, options?: { readonly forUpdate?: boolean }): Promise<Campaign | null>;
  /** Live campaigns whose deadline has come by `at` (#98), the earliest first, at most `limit`. */
  closeDue(at: Date, limit: number): Promise<string[]>;
  /**
   * Campaigns that collected, and are due to settle by `at` (#98): their week to pay is over, or
   * their project was cancelled (#99). The earliest first, at most `limit`.
   */
  settleDue(at: Date, limit: number): Promise<string[]>;
  /**
   * The active projects whose campaign was funded (#99), which the 90-day rule watches: by id,
   * after `after`, at most `limit`.
   */
  fundedActiveProjects(after: string | null, limit: number): Promise<string[]>;
  /** Keeps a new campaign and its rewards. Only in a unit of work. */
  insert(campaign: Campaign): Promise<void>;
  /** Saves a campaign's fields; its rewards stay as they are. Only in a unit of work. */
  update(campaign: Campaign): Promise<void>;
  /**
   * Puts `rewards`, in their order, in place of a draft's rewards: they change only while no
   * pledge can name them. Only in a unit of work.
   */
  replaceRewards(campaignId: string, rewards: readonly Reward[]): Promise<void>;
}
