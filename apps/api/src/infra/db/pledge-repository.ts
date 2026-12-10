import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import {
  type Pledge,
  PLEDGE_HOLD_GRACE_MS,
  type PledgeStatus,
  type PledgeTotals,
  STANDING_STATUSES,
  totalsOf,
  UNCHARGED_PLEDGE_STATUSES,
} from '../../domain/campaigns.js';
import type { OwedRefund } from '../../domain/collection.js';
import type { PledgeRepository, UnfinishedPledge } from '../../repositories/pledges.js';
import { campaigns, pledges } from './schema/campaigns.js';
import { income } from './schema/ledger.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type PledgeRow = typeof pledges.$inferSelect;

function toPledge(row: PledgeRow): Pledge {
  return row;
}

/** Pledges in Postgres. */
export class PostgresPledgeRepository implements PledgeRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(pledge: Pledge): Promise<void> {
    await this.#uow.transaction('PledgeRepository.insert').insert(pledges).values(pledge);
  }

  async update(pledge: Pledge): Promise<void> {
    const updated = await this.#uow
      .transaction('PledgeRepository.update')
      .update(pledges)
      .set({
        status: pledge.status,
        setupIntentId: pledge.setupIntentId,
        paymentMethodId: pledge.paymentMethodId,
        linkTokenHash: pledge.linkTokenHash,
        updatedAt: pledge.updatedAt,
        activatedAt: pledge.activatedAt,
        cancelledAt: pledge.cancelledAt,
        paymentIntentId: pledge.paymentIntentId,
        paidAt: pledge.paidAt,
        chargeFailure: pledge.chargeFailure,
        payCheckoutSessionId: pledge.payCheckoutSessionId,
        payCheckoutExpiresAt: pledge.payCheckoutExpiresAt,
        payAttempts: pledge.payAttempts,
        refundId: pledge.refundId,
        refundedCents: pledge.refundedCents,
        endedAt: pledge.endedAt,
      })
      .where(eq(pledges.id, pledge.id))
      .returning({ id: pledges.id });
    if (updated.length !== 1) throw new Error(`Pledge ${pledge.id} is not stored.`);
  }

  async get(pledgeId: string, options: { forUpdate?: boolean } = {}): Promise<Pledge | null> {
    const query = this.#uow.executor().select().from(pledges).where(eq(pledges.id, pledgeId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? toPledge(row) : null;
  }

  async listByStatus(campaignId: string, statuses: readonly PledgeStatus[]): Promise<Pledge[]> {
    if (statuses.length === 0) return [];
    const rows = await this.#uow
      .executor()
      .select()
      .from(pledges)
      .where(and(eq(pledges.campaignId, campaignId), inArray(pledges.status, [...statuses])))
      .orderBy(asc(pledges.createdAt), asc(pledges.id));
    return rows.map(toPledge);
  }

  async owedRefunds(projectId: string): Promise<OwedRefund[]> {
    const rows = await this.#uow
      .executor()
      .select({
        currency: campaigns.currency,
        amountCents: pledges.amountCents,
        paidCents: income.amountCents,
        refundedCents: income.refundedCents,
        grossCents: income.grossCents,
        feeCents: income.feeCents,
      })
      .from(pledges)
      .innerJoin(campaigns, eq(campaigns.id, pledges.campaignId))
      .leftJoin(income, eq(income.paymentIntentId, pledges.paymentIntentId))
      .where(
        and(
          eq(campaigns.projectId, projectId),
          eq(pledges.status, 'paid'),
          inArray(campaigns.status, ['failed', 'cancelled']),
          isNotNull(campaigns.collectUntil),
          // No payment recorded yet, or one that isn't disputed.
          isNull(income.disputeStatus),
        ),
      )
      .orderBy(asc(pledges.id));
    return rows.flatMap(
      ({ currency, amountCents, paidCents, refundedCents, grossCents, feeCents }) => {
        // A launched campaign has its currency: the table checks it.
        if (currency === null) return [];
        const settled =
          paidCents !== null && refundedCents !== null && grossCents !== null && feeCents !== null;
        return [
          {
            currency,
            amountCents,
            payment: settled
              ? { amountCents: paidCents, refundedCents, grossCents, feeCents }
              : null,
          },
        ];
      },
    );
  }

  async unfinished(limit: number): Promise<UnfinishedPledge[]> {
    const rows = await this.#uow
      .executor()
      .select({ pledgeId: pledges.id, status: pledges.status })
      .from(pledges)
      .innerJoin(campaigns, eq(campaigns.id, pledges.campaignId))
      .where(
        or(
          and(
            inArray(pledges.status, ['active', 'charging']),
            inArray(campaigns.status, ['collecting', 'funded']),
          ),
          and(
            eq(pledges.status, 'paid'),
            inArray(campaigns.status, ['failed', 'cancelled']),
            isNotNull(campaigns.collectUntil),
          ),
        ),
      )
      .orderBy(asc(pledges.updatedAt), asc(pledges.id))
      .limit(limit);
    return rows.map(({ pledgeId, status }) => ({
      pledgeId,
      work: status === 'paid' ? 'refund' : 'charge',
    }));
  }

  async byPayCheckoutSession(
    sessionId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<Pledge | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(pledges)
      .where(eq(pledges.payCheckoutSessionId, sessionId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? toPledge(row) : null;
  }

  async byCheckoutSession(
    sessionId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<Pledge | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(pledges)
      .where(eq(pledges.checkoutSessionId, sessionId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? toPledge(row) : null;
  }

  async byLinkHash(hash: string, options: { forUpdate?: boolean } = {}): Promise<Pledge | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(pledges)
      .where(eq(pledges.linkTokenHash, hash));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? toPledge(row) : null;
  }

  async totals(campaignId: string): Promise<PledgeTotals> {
    const rows = await this.#uow
      .executor()
      .select({
        status: pledges.status,
        rewardId: pledges.rewardId,
        refCode: pledges.refCode,
        backers: sql<number>`count(*)::int`,
        // A sum of bigints is a numeric, which the driver returns as text.
        pledgedCents: sql<string>`sum(${pledges.amountCents})`,
      })
      .from(pledges)
      .where(
        and(eq(pledges.campaignId, campaignId), inArray(pledges.status, [...STANDING_STATUSES])),
      )
      .groupBy(pledges.status, pledges.rewardId, pledges.refCode);
    return totalsOf(rows.map((row) => ({ ...row, pledgedCents: Number(row.pledgedCents) })));
  }

  async held(campaignId: string, at: Date): Promise<ReadonlyMap<string, number>> {
    const rows = await this.#uow
      .executor()
      .select({ rewardId: pledges.rewardId, held: sql<number>`count(*)::int` })
      .from(pledges)
      .where(
        and(
          eq(pledges.campaignId, campaignId),
          isNotNull(pledges.rewardId),
          or(
            inArray(pledges.status, [...STANDING_STATUSES]),
            and(
              eq(pledges.status, 'pending'),
              gt(pledges.checkoutExpiresAt, new Date(at.getTime() - PLEDGE_HOLD_GRACE_MS)),
            ),
          ),
        ),
      )
      .groupBy(pledges.rewardId);
    return new Map(
      rows.flatMap(({ rewardId, held }) => (rewardId === null ? [] : [[rewardId, held]])),
    );
  }

  async countReferred(projectId: string, refCode: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: sql<number>`count(*)::int` })
      .from(pledges)
      .innerJoin(campaigns, eq(campaigns.id, pledges.campaignId))
      .where(
        and(
          eq(campaigns.projectId, projectId),
          eq(pledges.refCode, refCode),
          inArray(pledges.status, [...STANDING_STATUSES]),
        ),
      );
    return row?.count ?? 0;
  }

  async forgetUnchargedEmails(endedBefore: Date): Promise<number> {
    const db = this.#uow.executor();
    const ended = db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(lt(campaigns.endedAt, endedBefore));
    const forgotten = await db
      .update(pledges)
      .set({ email: null })
      .where(
        and(
          isNotNull(pledges.email),
          inArray(pledges.status, [...UNCHARGED_PLEDGE_STATUSES]),
          inArray(pledges.campaignId, ended),
        ),
      );
    return forgotten.rowCount ?? 0;
  }

  async listByEmail(email: string): Promise<Pledge[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(pledges)
      .where(eq(pledges.email, email))
      .orderBy(asc(pledges.createdAt), asc(pledges.id));
    return rows.map(toPledge);
  }

  async countWithStatus(status: PledgeStatus): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count() })
      .from(pledges)
      .where(eq(pledges.status, status));
    return row?.count ?? 0;
  }
}
