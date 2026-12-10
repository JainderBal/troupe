import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  min,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Currency } from '../../domain/money.js';
import type { TimePosition } from '../../domain/pagination.js';
import { type Backlog, NO_BACKLOG } from '../../domain/system-status.js';
import {
  PAID_OUT_STATUSES,
  type Payout,
  type PayoutStatus,
  type PayoutUnwind,
  type Transfer,
  type TransferReversal,
  UNSENT_STATUSES,
} from '../../domain/payouts.js';
import type {
  PayoutPageQuery,
  PayoutRepository,
  PayoutUnwindRepository,
  TransferRepository,
} from '../../repositories/payouts.js';
import {
  payoutApprovals,
  payoutUnwinds,
  payouts,
  transferReversals,
  transfers,
} from './schema/payouts.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type PayoutRow = typeof payouts.$inferSelect;

/** Rows that come after `at`, newest first, by a time column and the id. */
function olderThan(time: AnyPgColumn, id: AnyPgColumn, at: TimePosition): SQL {
  return sql`(${time}, ${id}) < (${at.createdAt.toISOString()}::timestamptz, ${at.id}::uuid)`;
}

/** Payouts in Postgres, with every version's approvals. */
export class PostgresPayoutRepository implements PayoutRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(payout: Payout): Promise<void> {
    const { approvals: _approvals, ...row } = payout;
    await this.#uow.transaction('PayoutRepository.insert').insert(payouts).values(row);
    await this.#approve(payout);
  }

  async update(payout: Payout): Promise<void> {
    const { id, approvals: _approvals, ...changes } = payout;
    const updated = await this.#uow
      .transaction('PayoutRepository.update')
      .update(payouts)
      .set(changes)
      .where(eq(payouts.id, id))
      .returning({ id: payouts.id });
    if (updated.length === 0) throw new Error(`Payout ${id} is not stored.`);
    await this.#approve(payout);
  }

  /** Adds the current version's approvals that aren't kept yet. */
  async #approve(payout: Payout): Promise<void> {
    if (payout.approvals.length === 0) return;
    await this.#uow
      .executor()
      .insert(payoutApprovals)
      .values(
        payout.approvals.map(({ userId, at }) => ({
          payoutId: payout.id,
          statementVersion: payout.statementVersion,
          userId,
          approvedAt: at,
        })),
      )
      .onConflictDoNothing();
  }

  async get(
    projectId: string,
    payoutId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<Payout | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(payouts)
      .where(and(eq(payouts.projectId, projectId), eq(payouts.id, payoutId)));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row === undefined ? null : ((await this.#complete([row]))[0] ?? null);
  }

  async list(projectId: string, query: PayoutPageQuery): Promise<Payout[]> {
    const conditions: SQL[] = [eq(payouts.projectId, projectId)];
    if (query.before !== null) {
      conditions.push(olderThan(payouts.createdAt, payouts.id, query.before));
    }
    const rows = await this.#uow
      .executor()
      .select()
      .from(payouts)
      .where(and(...conditions))
      .orderBy(desc(payouts.createdAt), desc(payouts.id))
      .limit(query.limit + 1);
    return this.#complete(rows);
  }

  async open(
    projectId: string,
    currency: Currency,
    options: { forUpdate?: boolean } = {},
  ): Promise<Payout | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(payouts)
      .where(
        and(
          eq(payouts.projectId, projectId),
          eq(payouts.currency, currency),
          eq(payouts.status, 'proposed'),
        ),
      );
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row === undefined ? null : ((await this.#complete([row]))[0] ?? null);
  }

  async paidOut(projectId: string, currency: Currency): Promise<Payout[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(payouts)
      .where(
        and(
          eq(payouts.projectId, projectId),
          eq(payouts.currency, currency),
          inArray(payouts.status, [...PAID_OUT_STATUSES]),
        ),
      )
      .orderBy(asc(payouts.number));
    return this.#complete(rows);
  }

  async count(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: sql<number>`count(*)::int` })
      .from(payouts)
      .where(eq(payouts.projectId, projectId));
    return row?.count ?? 0;
  }

  async withStatus(statuses: readonly PayoutStatus[], limit: number): Promise<Payout[]> {
    if (statuses.length === 0) return [];
    const rows = await this.#uow
      .executor()
      .select()
      .from(payouts)
      .where(inArray(payouts.status, [...statuses]))
      .orderBy(asc(payouts.createdAt), asc(payouts.id))
      .limit(limit);
    return this.#complete(rows);
  }

  async #complete(rows: readonly PayoutRow[]): Promise<Payout[]> {
    if (rows.length === 0) return [];
    const approvals = await this.#uow
      .executor()
      .select()
      .from(payoutApprovals)
      .where(
        inArray(
          payoutApprovals.payoutId,
          rows.map(({ id }) => id),
        ),
      )
      .orderBy(asc(payoutApprovals.approvedAt), asc(payoutApprovals.userId));
    return rows.map((row) => ({
      ...row,
      approvals: approvals
        .filter(
          ({ payoutId, statementVersion }) =>
            payoutId === row.id && statementVersion === row.statementVersion,
        )
        .map(({ userId, approvedAt }) => ({ userId, at: approvedAt })),
    }));
  }

  async awaitingApproval(): Promise<Backlog> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count(), oldestAt: min(payouts.createdAt) })
      .from(payouts)
      .where(eq(payouts.status, 'proposed'));
    return row ?? NO_BACKLOG;
  }
}

/** Transfers in Postgres. */
export class PostgresTransferRepository implements TransferRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(rows: readonly Transfer[]): Promise<void> {
    const tx = this.#uow.transaction('TransferRepository.insert');
    if (rows.length === 0) return;
    await tx.insert(transfers).values([...rows]);
  }

  async update(transfer: Transfer): Promise<void> {
    const { id, ...changes } = transfer;
    const updated = await this.#uow
      .transaction('TransferRepository.update')
      .update(transfers)
      .set(changes)
      .where(eq(transfers.id, id))
      .returning({ id: transfers.id });
    if (updated.length === 0) throw new Error(`Transfer ${id} is not stored.`);
  }

  async get(transferId: string, options: { forUpdate?: boolean } = {}): Promise<Transfer | null> {
    const query = this.#uow.executor().select().from(transfers).where(eq(transfers.id, transferId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async ofPayout(payoutId: string, options: { forUpdate?: boolean } = {}): Promise<Transfer[]> {
    const query = this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(eq(transfers.payoutId, payoutId))
      .orderBy(asc(transfers.createdAt), asc(transfers.id));
    return options.forUpdate === true ? query.for('update') : query;
  }

  async byStripeId(stripeTransferId: string): Promise<Transfer | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(eq(transfers.stripeTransferId, stripeTransferId));
    return row ?? null;
  }

  async unsent(projectId: string): Promise<Transfer[]> {
    return this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(
        and(eq(transfers.projectId, projectId), inArray(transfers.status, [...UNSENT_STATUSES])),
      )
      .orderBy(asc(transfers.createdAt), asc(transfers.id));
  }

  async heldFor(userId: string): Promise<Transfer[]> {
    return this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(and(eq(transfers.userId, userId), eq(transfers.status, 'held')))
      .orderBy(asc(transfers.createdAt), asc(transfers.id));
  }

  async heldSince(createdBefore: Date, limit: number): Promise<Transfer[]> {
    return this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(
        and(
          eq(transfers.status, 'held'),
          isNull(transfers.heldRemindedAt),
          lte(transfers.createdAt, createdBefore),
        ),
      )
      .orderBy(asc(transfers.createdAt), asc(transfers.id))
      .limit(limit);
  }

  async ofUser(userId: string, query: PayoutPageQuery): Promise<Transfer[]> {
    const conditions: SQL[] = [eq(transfers.userId, userId)];
    if (query.before !== null) {
      conditions.push(olderThan(transfers.createdAt, transfers.id, query.before));
    }
    return this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(and(...conditions))
      .orderBy(desc(transfers.createdAt), desc(transfers.id))
      .limit(query.limit + 1);
  }

  async projectsOf(userId: string): Promise<string[]> {
    const rows = await this.#uow
      .executor()
      .selectDistinct({ projectId: transfers.projectId })
      .from(transfers)
      .where(eq(transfers.userId, userId))
      .orderBy(asc(transfers.projectId));
    return rows.map(({ projectId }) => projectId);
  }

  async stuck(): Promise<{ readonly held: Backlog; readonly failed: number }> {
    const rows = await this.#uow
      .executor()
      .select({ status: transfers.status, count: count(), oldestAt: min(transfers.createdAt) })
      .from(transfers)
      .where(inArray(transfers.status, ['held', 'failed']))
      .groupBy(transfers.status);
    const held = rows.find((row) => row.status === 'held');
    return {
      held: held === undefined ? NO_BACKLOG : { count: held.count, oldestAt: held.oldestAt },
      failed: rows.find((row) => row.status === 'failed')?.count ?? 0,
    };
  }

  async sentSince(since: Date, limit: number): Promise<Transfer[]> {
    return this.#uow
      .executor()
      .select()
      .from(transfers)
      .where(gte(transfers.sentAt, since))
      .orderBy(asc(transfers.sentAt), asc(transfers.id))
      .limit(limit);
  }
}

/** Unwinds and reversals in Postgres. */
export class PostgresPayoutUnwindRepository implements PayoutUnwindRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(unwind: PayoutUnwind, reversals: readonly TransferReversal[]): Promise<void> {
    const tx = this.#uow.transaction('PayoutUnwindRepository.insert');
    await tx.insert(payoutUnwinds).values(unwind);
    if (reversals.length > 0) await tx.insert(transferReversals).values([...reversals]);
  }

  async ofProject(projectId: string, currency: Currency): Promise<PayoutUnwind[]> {
    return this.#uow
      .executor()
      .select()
      .from(payoutUnwinds)
      .where(and(eq(payoutUnwinds.projectId, projectId), eq(payoutUnwinds.currency, currency)))
      .orderBy(asc(payoutUnwinds.createdAt), asc(payoutUnwinds.id));
  }

  async reversal(
    reversalId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<TransferReversal | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(transferReversals)
      .where(eq(transferReversals.id, reversalId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async updateReversal(reversal: TransferReversal): Promise<void> {
    const { id, ...changes } = reversal;
    const updated = await this.#uow
      .transaction('PayoutUnwindRepository.updateReversal')
      .update(transferReversals)
      .set(changes)
      .where(eq(transferReversals.id, id))
      .returning({ id: transferReversals.id });
    if (updated.length === 0) throw new Error(`Reversal ${id} is not stored.`);
  }

  async reversalsOf(projectId: string, currency: Currency): Promise<TransferReversal[]> {
    return this.#uow
      .executor()
      .select()
      .from(transferReversals)
      .where(
        and(eq(transferReversals.projectId, projectId), eq(transferReversals.currency, currency)),
      )
      .orderBy(asc(transferReversals.createdAt), asc(transferReversals.id));
  }

  async pending(limit: number): Promise<TransferReversal[]> {
    return this.#uow
      .executor()
      .select()
      .from(transferReversals)
      .where(eq(transferReversals.status, 'pending'))
      .orderBy(asc(transferReversals.createdAt), asc(transferReversals.id))
      .limit(limit);
  }
}
