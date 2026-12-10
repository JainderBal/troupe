import {
  type Campaign,
  holdsReward,
  type Pledge,
  type PledgeTotals,
  totalsOf,
} from '../../domain/campaigns.js';
import type { PledgeRepository } from '../pledges.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Pledges in the memory store. */
export class MemoryPledgeRepository implements PledgeRepository {
  readonly #rows: MemoryTable<Pledge>;
  readonly #campaigns: MemoryTable<Campaign>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'pledges');
    this.#campaigns = new MemoryTable(store, 'campaigns');
    this.#uow = uow;
  }

  insert(pledge: Pledge): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PledgeRepository.insert'));
    }
    // Like the table's unique indexes: one pledge per Checkout, and per link.
    const taken = this.#rows
      .all()
      .some(
        (row) =>
          row.checkoutSessionId === pledge.checkoutSessionId ||
          (pledge.linkTokenHash !== null && row.linkTokenHash === pledge.linkTokenHash),
      );
    if (taken) return Promise.reject(new Error(`Pledge ${pledge.id} repeats a unique value.`));
    this.#rows.insert(pledge);
    return Promise.resolve();
  }

  update(pledge: Pledge): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PledgeRepository.update'));
    }
    if (!this.#rows.update(pledge)) {
      return Promise.reject(new Error(`Pledge ${pledge.id} is not stored.`));
    }
    return Promise.resolve();
  }

  get(pledgeId: string): Promise<Pledge | null> {
    return Promise.resolve(this.#rows.get(pledgeId));
  }

  byCheckoutSession(sessionId: string): Promise<Pledge | null> {
    return Promise.resolve(
      this.#rows.all().find((row) => row.checkoutSessionId === sessionId) ?? null,
    );
  }

  byLinkHash(hash: string): Promise<Pledge | null> {
    return Promise.resolve(this.#rows.all().find((row) => row.linkTokenHash === hash) ?? null);
  }

  totals(campaignId: string): Promise<PledgeTotals> {
    return Promise.resolve(
      totalsOf(
        this.#rows
          .all()
          .filter((row) => row.campaignId === campaignId && row.status === 'active')
          .map(({ rewardId, refCode, amountCents }) => ({
            rewardId,
            refCode,
            backers: 1,
            pledgedCents: amountCents,
          })),
      ),
    );
  }

  held(campaignId: string, at: Date): Promise<ReadonlyMap<string, number>> {
    const held = new Map<string, number>();
    for (const row of this.#rows.all()) {
      if (row.campaignId !== campaignId || row.rewardId === null || !holdsReward(row, at)) continue;
      held.set(row.rewardId, (held.get(row.rewardId) ?? 0) + 1);
    }
    return Promise.resolve(held);
  }

  countReferred(projectId: string, refCode: string): Promise<number> {
    const campaignIds = new Set(
      this.#campaigns
        .all()
        .filter((campaign) => campaign.projectId === projectId)
        .map(({ id }) => id),
    );
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            campaignIds.has(row.campaignId) && row.refCode === refCode && row.status === 'active',
        ).length,
    );
  }
}
