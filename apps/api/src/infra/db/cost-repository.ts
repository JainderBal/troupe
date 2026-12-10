import { and, asc, count, desc, eq, inArray, isNull, lte, min, type SQL, sql } from 'drizzle-orm';
import { type Cost, type CostStatus, UNRELEASED_COST_STATUSES } from '../../domain/costs.js';
import { type Backlog, NO_BACKLOG } from '../../domain/system-status.js';
import type { CostQuery, CostRepository } from '../../repositories/costs.js';
import { costApprovals, costShares, costs } from './schema/costs.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type CostRow = typeof costs.$inferSelect;

/** The costs not yet funded, which a deadline that passes cancels (#44). */
const UNFUNDED_STATUSES: readonly CostStatus[] = ['open', 'approved', 'funding'];

/** A cost's own row: its receipt in its columns, its shares and approvals in their tables. */
function toRow(cost: Cost): typeof costs.$inferInsert {
  const { shares: _shares, approvals: _approvals, receipt, ...row } = cost;
  return {
    ...row,
    receiptAssetId: receipt?.assetId ?? null,
    spentCents: receipt?.spentCents ?? null,
    receiptNote: receipt?.note ?? null,
    completedAt: receipt?.at ?? null,
  };
}

function fromRow(row: CostRow): Omit<Cost, 'shares' | 'approvals'> {
  const { receiptAssetId, spentCents, receiptNote, completedAt, ...cost } = row;
  return {
    ...cost,
    receipt:
      completedAt === null || spentCents === null
        ? null
        : { assetId: receiptAssetId, spentCents, note: receiptNote, at: completedAt },
  };
}

/** Shared costs in Postgres, with their shares and every version's approvals. */
export class PostgresCostRepository implements CostRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(cost: Cost): Promise<void> {
    await this.#uow.transaction('CostRepository.insert').insert(costs).values(toRow(cost));
    await this.#share(cost);
    await this.#approve(cost);
  }

  async update(cost: Cost): Promise<void> {
    const { id, ...changes } = toRow(cost);
    const tx = this.#uow.transaction('CostRepository.update');
    const updated = await tx
      .update(costs)
      .set(changes)
      .where(eq(costs.id, id))
      .returning({ id: costs.id });
    if (updated.length === 0) throw new Error(`Cost ${id} is not stored.`);
    // The shares are the version's: a counter-offer replaces them all.
    await tx.delete(costShares).where(eq(costShares.costId, id));
    await this.#share(cost);
    await this.#approve(cost);
  }

  async #share(cost: Cost): Promise<void> {
    if (cost.shares.length === 0) return;
    await this.#uow
      .executor()
      .insert(costShares)
      .values(
        cost.shares.map(({ userId, amountCents }, position) => ({
          costId: cost.id,
          userId,
          amountCents,
          position,
        })),
      );
  }

  /** Adds the version's approvals that aren't kept yet. */
  async #approve(cost: Cost): Promise<void> {
    if (cost.approvals.length === 0) return;
    await this.#uow
      .executor()
      .insert(costApprovals)
      .values(
        cost.approvals.map(({ userId, at }) => ({
          costId: cost.id,
          version: cost.version,
          userId,
          approvedAt: at,
        })),
      )
      .onConflictDoNothing();
  }

  async get(
    projectId: string,
    costId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<Cost | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(costs)
      .where(and(eq(costs.projectId, projectId), eq(costs.id, costId)));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row === undefined ? null : ((await this.#complete([row]))[0] ?? null);
  }

  async list(projectId: string, query: CostQuery): Promise<Cost[]> {
    const { status, before, limit } = query;
    const conditions: SQL[] = [eq(costs.projectId, projectId)];
    if (status !== null) conditions.push(eq(costs.status, status));
    if (before !== null) {
      conditions.push(
        sql`(${costs.createdAt}, ${costs.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    const rows = await this.#uow
      .executor()
      .select()
      .from(costs)
      .where(and(...conditions))
      .orderBy(desc(costs.createdAt), desc(costs.id))
      .limit(limit + 1);
    return this.#complete(rows);
  }

  async unreleased(projectId: string, options: { forUpdate?: boolean } = {}): Promise<Cost[]> {
    const query = this.#uow
      .executor()
      .select()
      .from(costs)
      .where(
        and(eq(costs.projectId, projectId), inArray(costs.status, [...UNRELEASED_COST_STATUSES])),
      )
      .orderBy(asc(costs.createdAt), asc(costs.id));
    return this.#complete(options.forUpdate === true ? await query.for('update') : await query);
  }

  async withStatus(status: CostStatus, limit: number): Promise<Cost[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(costs)
      .where(eq(costs.status, status))
      .orderBy(asc(costs.createdAt), asc(costs.id))
      .limit(limit);
    return this.#complete(rows);
  }

  async pastDeadline(now: Date, limit: number): Promise<Cost[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(costs)
      .where(and(inArray(costs.status, [...UNFUNDED_STATUSES]), lte(costs.deadline, now)))
      .orderBy(asc(costs.deadline), asc(costs.id))
      .limit(limit);
    return this.#complete(rows);
  }

  async repayable(projectId: string): Promise<Cost[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(costs)
      .where(and(eq(costs.projectId, projectId), inArray(costs.status, ['released', 'completed'])))
      .orderBy(asc(costs.createdAt), asc(costs.id));
    return this.#complete(rows);
  }

  async boughtBy(userId: string, status: CostStatus): Promise<Cost[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(costs)
      .where(and(eq(costs.buyerId, userId), eq(costs.status, status)))
      .orderBy(asc(costs.createdAt), asc(costs.id));
    return this.#complete(rows);
  }

  async receiptsOverdue(releasedBefore: Date, limit: number): Promise<Cost[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(costs)
      .where(
        and(
          eq(costs.status, 'released'),
          isNull(costs.receiptRemindedAt),
          lte(costs.releasedAt, releasedBefore),
        ),
      )
      .orderBy(asc(costs.releasedAt), asc(costs.id))
      .limit(limit);
    return this.#complete(rows);
  }

  /** The rows with their shares, in order, and their versions' approvals, in the order given. */
  async #complete(rows: readonly CostRow[]): Promise<Cost[]> {
    if (rows.length === 0) return [];
    const ids = rows.map(({ id }) => id);
    const executor = this.#uow.executor();
    const shares = await executor
      .select()
      .from(costShares)
      .where(inArray(costShares.costId, ids))
      .orderBy(asc(costShares.costId), asc(costShares.position));
    const approvals = await executor
      .select()
      .from(costApprovals)
      .where(inArray(costApprovals.costId, ids))
      .orderBy(asc(costApprovals.approvedAt), asc(costApprovals.userId));
    return rows.map((row) => ({
      ...fromRow(row),
      shares: shares
        .filter(({ costId }) => costId === row.id)
        .map(({ userId, amountCents }) => ({ userId, amountCents })),
      approvals: approvals
        .filter(({ costId, version }) => costId === row.id && version === row.version)
        .map(({ userId, approvedAt }) => ({ userId, at: approvedAt })),
    }));
  }

  async refunding(): Promise<Backlog> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count(), oldestAt: min(costs.updatedAt) })
      .from(costs)
      .where(eq(costs.status, 'refunding'));
    return row ?? NO_BACKLOG;
  }

  async countUnfundedBy(by: Date): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count() })
      .from(costs)
      .where(and(inArray(costs.status, ['approved', 'funding']), lte(costs.deadline, by)));
    return row?.count ?? 0;
  }
}
