import {
  type Campaign,
  holdsReward,
  isStanding,
  type Pledge,
  type PledgeStatus,
  type PledgeTotals,
  totalsOf,
  UNCHARGED_PLEDGE_STATUSES,
} from '../../domain/campaigns.js';
import { type OwedRefund, refundDue } from '../../domain/collection.js';
import type { Income } from '../../domain/ledger.js';
import type { PledgeRepository, UnfinishedPledge } from '../pledges.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Pledges in the memory store. */
export class MemoryPledgeRepository implements PledgeRepository {
  readonly #rows: MemoryTable<Pledge>;
  readonly #campaigns: MemoryTable<Campaign>;
  readonly #income: MemoryTable<Income>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'pledges');
    this.#campaigns = new MemoryTable(store, 'campaigns');
    this.#income = new MemoryTable(store, 'income');
    this.#uow = uow;
  }

  insert(pledge: Pledge): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PledgeRepository.insert'));
    }
    if (this.#repeats(pledge)) {
      return Promise.reject(new Error(`Pledge ${pledge.id} repeats a unique value.`));
    }
    this.#rows.insert(pledge);
    return Promise.resolve();
  }

  update(pledge: Pledge): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PledgeRepository.update'));
    }
    if (this.#repeats(pledge)) {
      return Promise.reject(new Error(`Pledge ${pledge.id} repeats a unique value.`));
    }
    if (!this.#rows.update(pledge)) {
      return Promise.reject(new Error(`Pledge ${pledge.id} is not stored.`));
    }
    return Promise.resolve();
  }

  /** Like the table's unique indexes: one pledge per Checkout, link and payment. */
  #repeats(pledge: Pledge): boolean {
    const same = (a: string | null, b: string | null): boolean => a !== null && a === b;
    return this.#rows
      .all()
      .some(
        (row) =>
          row.id !== pledge.id &&
          (row.checkoutSessionId === pledge.checkoutSessionId ||
            same(pledge.linkTokenHash, row.linkTokenHash) ||
            same(pledge.paymentIntentId, row.paymentIntentId) ||
            same(pledge.payCheckoutSessionId, row.payCheckoutSessionId)),
      );
  }

  get(pledgeId: string): Promise<Pledge | null> {
    return Promise.resolve(this.#rows.get(pledgeId));
  }

  listByStatus(campaignId: string, statuses: readonly PledgeStatus[]): Promise<Pledge[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.campaignId === campaignId && statuses.includes(row.status))
        .sort(oldestFirst),
    );
  }

  owedRefunds(projectId: string): Promise<OwedRefund[]> {
    const campaigns = new Map(
      this.#campaigns
        .all()
        .filter((campaign) => campaign.projectId === projectId)
        .map((campaign) => [campaign.id, campaign]),
    );
    const payments = new Map(this.#income.all().map((row) => [row.paymentIntentId, row]));
    return Promise.resolve(
      this.#rows
        .all()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .flatMap((pledge): OwedRefund[] => {
          const campaign = campaigns.get(pledge.campaignId);
          const currency = campaign?.currency ?? null;
          if (campaign === undefined || currency === null || !refundDue(pledge, campaign)) {
            return [];
          }
          const income =
            pledge.paymentIntentId === null ? undefined : payments.get(pledge.paymentIntentId);
          if (income !== undefined && income.disputeStatus !== null) return [];
          const settlement = income?.settlement ?? null;
          return [
            {
              currency,
              amountCents: pledge.amountCents,
              payment:
                income === undefined || settlement === null
                  ? null
                  : {
                      amountCents: income.amountCents,
                      refundedCents: income.refundedCents,
                      grossCents: settlement.grossCents,
                      feeCents: settlement.feeCents,
                    },
            },
          ];
        }),
    );
  }

  unfinished(limit: number): Promise<UnfinishedPledge[]> {
    const statusOf = new Map(this.#campaigns.all().map((row) => [row.id, row]));
    const work = (pledge: Pledge): UnfinishedPledge['work'] | null => {
      const campaign = statusOf.get(pledge.campaignId);
      if (campaign === undefined) return null;
      if (
        (pledge.status === 'active' || pledge.status === 'charging') &&
        (campaign.status === 'collecting' || campaign.status === 'funded')
      ) {
        return 'charge';
      }
      return refundDue(pledge, campaign) ? 'refund' : null;
    };
    return Promise.resolve(
      this.#rows
        .all()
        .sort(
          (a, b) =>
            a.updatedAt.getTime() - b.updatedAt.getTime() ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .flatMap((pledge) => {
          const kind = work(pledge);
          return kind === null ? [] : [{ pledgeId: pledge.id, work: kind }];
        })
        .slice(0, limit),
    );
  }

  byPayCheckoutSession(sessionId: string): Promise<Pledge | null> {
    return Promise.resolve(
      this.#rows.all().find((row) => row.payCheckoutSessionId === sessionId) ?? null,
    );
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
          .filter((row) => row.campaignId === campaignId && isStanding(row.status))
          .map(({ status, rewardId, refCode, amountCents }) => ({
            status,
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
            campaignIds.has(row.campaignId) && row.refCode === refCode && isStanding(row.status),
        ).length,
    );
  }

  forgetUnchargedEmails(endedBefore: Date): Promise<number> {
    const ended = new Set(
      this.#campaigns
        .all()
        .filter(({ endedAt }) => endedAt !== null && endedAt.getTime() < endedBefore.getTime())
        .map(({ id }) => id),
    );
    const uncharged: readonly PledgeStatus[] = UNCHARGED_PLEDGE_STATUSES;
    const due = this.#rows
      .all()
      .filter(
        (pledge) =>
          pledge.email !== null &&
          ended.has(pledge.campaignId) &&
          uncharged.includes(pledge.status),
      );
    for (const pledge of due) this.#rows.update({ ...pledge, email: null });
    return Promise.resolve(due.length);
  }

  listByEmail(email: string): Promise<Pledge[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((pledge) => pledge.email === email)
        .sort(oldestFirst),
    );
  }

  countWithStatus(status: PledgeStatus): Promise<number> {
    return Promise.resolve(this.#rows.all().filter((pledge) => pledge.status === status).length);
  }
}

function oldestFirst(a: Pledge, b: Pledge): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
