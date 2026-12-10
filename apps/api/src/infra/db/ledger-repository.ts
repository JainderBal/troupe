import { and, asc, desc, eq, gte, inArray, isNotNull, lt, or, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type {
  Holding,
  Income,
  LedgerEntry,
  Reconciliation,
  Settlement,
} from '../../domain/ledger.js';
import { compareTotals, type EntryTotal, type MoneyRange } from '../../domain/money-summary.js';
import type { TimePosition } from '../../domain/pagination.js';
import type {
  IncomeHeld,
  IncomeQuery,
  IncomeRepository,
  LedgerQuery,
  LedgerRepository,
  ReconciliationQuery,
  ReconciliationRepository,
  ReferralCount,
  ReferralRef,
} from '../../repositories/ledger.js';
import { income, ledgerEntries, reconciliations } from './schema/ledger.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type IncomeRow = typeof income.$inferSelect;
type EntryRow = typeof ledgerEntries.$inferSelect;
type ReconciliationRow = typeof reconciliations.$inferSelect;

/** Rows that come after `at`, newest first, by a time column and the id. */
function olderThan(time: AnyPgColumn, id: AnyPgColumn, at: TimePosition): SQL {
  return sql`(${time}, ${id}) < (${at.createdAt.toISOString()}::timestamptz, ${at.id}::uuid)`;
}

function toIncomeRow(value: Income): IncomeRow {
  const { settlement, ...rest } = value;
  return {
    ...rest,
    balanceTransactionId: settlement?.balanceTransactionId ?? null,
    grossCents: settlement?.grossCents ?? null,
    feeCents: settlement?.feeCents ?? null,
    netCents: settlement?.netCents ?? null,
    settledCurrency: settlement?.currency ?? null,
  };
}

function toIncome(row: IncomeRow): Income {
  const { balanceTransactionId, grossCents, feeCents, netCents, settledCurrency, ...rest } = row;
  const settlement: Settlement | null =
    balanceTransactionId === null ||
    grossCents === null ||
    feeCents === null ||
    netCents === null ||
    settledCurrency === null
      ? null
      : { balanceTransactionId, grossCents, feeCents, netCents, currency: settledCurrency };
  return { ...rest, settlement };
}

/** Income in Postgres. */
export class PostgresIncomeRepository implements IncomeRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(value: Income): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('IncomeRepository.insert')
      .insert(income)
      .values(toIncomeRow(value))
      // A payment or charge recorded already, by a webhook or a reconciliation.
      .onConflictDoNothing()
      .returning({ id: income.id });
    return inserted.length > 0;
  }

  async get(projectId: string, incomeId: string): Promise<Income | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(income)
      .where(and(eq(income.projectId, projectId), eq(income.id, incomeId)));
    return row ? toIncome(row) : null;
  }

  async byCharge(chargeId: string, options: { forUpdate?: boolean } = {}): Promise<Income | null> {
    const query = this.#uow.executor().select().from(income).where(eq(income.chargeId, chargeId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? toIncome(row) : null;
  }

  async byPaymentIntent(paymentIntentId: string): Promise<Income | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(income)
      .where(eq(income.paymentIntentId, paymentIntentId));
    return row ? toIncome(row) : null;
  }

  async update(value: Income): Promise<void> {
    const row = toIncomeRow(value);
    const updated = await this.#uow
      .executor()
      .update(income)
      .set({
        balanceTransactionId: row.balanceTransactionId,
        grossCents: row.grossCents,
        feeCents: row.feeCents,
        netCents: row.netCents,
        settledCurrency: row.settledCurrency,
        refundedCents: row.refundedCents,
        disputeStatus: row.disputeStatus,
        status: row.status,
        updatedAt: row.updatedAt,
      })
      .where(eq(income.id, value.id))
      .returning({ id: income.id });
    if (updated.length !== 1) throw new Error(`Income ${value.id} is not stored.`);
  }

  async list(projectId: string, query: IncomeQuery): Promise<Income[]> {
    const { from, to, kind, sourceKey, refCode, before, limit } = query;
    const conditions: SQL[] = [eq(income.projectId, projectId)];
    if (from !== null) conditions.push(gte(income.paidAt, from));
    if (to !== null) conditions.push(lt(income.paidAt, to));
    if (kind !== null) conditions.push(eq(income.kind, kind));
    if (sourceKey !== null) conditions.push(eq(income.sourceKey, sourceKey));
    if (refCode !== null) conditions.push(eq(income.refCode, refCode));
    if (before !== null) conditions.push(olderThan(income.paidAt, income.id, before));
    const rows = await this.#uow
      .executor()
      .select()
      .from(income)
      .where(and(...conditions))
      .orderBy(desc(income.paidAt), desc(income.id))
      .limit(limit + 1);
    return rows.map(toIncome);
  }

  async exists(projectId: string): Promise<boolean> {
    const [row] = await this.#uow
      .executor()
      .select({ id: income.id })
      .from(income)
      .where(eq(income.projectId, projectId))
      .limit(1);
    return row !== undefined;
  }

  async paidBy(email: string): Promise<Income[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(income)
      .where(sql`lower(${income.payerEmail}) = ${email}`)
      .orderBy(asc(income.paidAt), asc(income.id));
    return rows.map(toIncome);
  }

  async forgetPayer(email: string): Promise<number> {
    const forgotten = await this.#uow
      .executor()
      .update(income)
      .set({ payerEmail: null })
      .where(sql`lower(${income.payerEmail}) = ${email}`);
    return forgotten.rowCount ?? 0;
  }
}

/** The ledger in Postgres, where a trigger keeps it append-only. */
export class PostgresLedgerRepository implements LedgerRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async append(entries: readonly LedgerEntry[]): Promise<LedgerEntry[]> {
    const tx = this.#uow.transaction('LedgerRepository.append');
    if (entries.length === 0) return [];
    const added = await tx
      .insert(ledgerEntries)
      .values([...entries])
      // An entry for a balance transaction the ledger mirrors already.
      .onConflictDoNothing({
        target: [ledgerEntries.balanceTransactionId, ledgerEntries.kind],
      })
      .returning({ id: ledgerEntries.id });
    const ids = new Set(added.map(({ id }) => id));
    return entries.filter(({ id }) => ids.has(id));
  }

  async list(projectId: string, query: LedgerQuery): Promise<LedgerEntry[]> {
    const { from, to, before, limit } = query;
    const conditions: SQL[] = [eq(ledgerEntries.projectId, projectId)];
    if (from !== null) conditions.push(gte(ledgerEntries.occurredAt, from));
    if (to !== null) conditions.push(lt(ledgerEntries.occurredAt, to));
    if (before !== null) {
      conditions.push(olderThan(ledgerEntries.occurredAt, ledgerEntries.id, before));
    }
    const rows: EntryRow[] = await this.#uow
      .executor()
      .select()
      .from(ledgerEntries)
      .where(and(...conditions))
      .orderBy(desc(ledgerEntries.occurredAt), desc(ledgerEntries.id))
      .limit(limit + 1);
    return rows;
  }

  async ofIncome(incomeId: string): Promise<LedgerEntry[]> {
    return this.#uow
      .executor()
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.incomeId, incomeId))
      .orderBy(asc(ledgerEntries.occurredAt), asc(ledgerEntries.id));
  }

  async holdings(projectId: string): Promise<Holding[]> {
    const rows = await this.#uow
      .executor()
      .select({
        currency: ledgerEntries.currency,
        // A sum of bigints is a numeric, which the driver returns as text.
        cents: sql<string>`sum(${ledgerEntries.cents})`,
      })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.projectId, projectId))
      .groupBy(ledgerEntries.currency)
      .orderBy(asc(ledgerEntries.currency));
    return rows.map(({ currency, cents }) => ({ currency, cents: Number(cents) }));
  }

  async paidOut(projectId: string): Promise<boolean> {
    const [row] = await this.#uow
      .executor()
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.projectId, projectId), eq(ledgerEntries.kind, 'transfer')))
      .limit(1);
    return row !== undefined;
  }

  async payable(projectId: string): Promise<Holding[]> {
    const rows = await this.#uow
      .executor()
      .select({
        currency: ledgerEntries.currency,
        cents: sql<string>`sum(${ledgerEntries.cents})`,
      })
      .from(ledgerEntries)
      .where(
        and(
          eq(ledgerEntries.projectId, projectId),
          or(
            isNotNull(ledgerEntries.incomeId),
            inArray(ledgerEntries.kind, ['transfer', 'transfer_reversal', 'cost_repaid']),
          ),
        ),
      )
      .groupBy(ledgerEntries.currency)
      .orderBy(asc(ledgerEntries.currency));
    return rows.map(({ currency, cents }) => ({ currency, cents: Number(cents) }));
  }

  async incomeHeld(projectId: string): Promise<IncomeHeld[]> {
    const rows = await this.#uow
      .executor()
      .select({
        incomeId: income.id,
        agreementVersion: income.agreementVersion,
        currency: ledgerEntries.currency,
        cents: sql<string>`sum(${ledgerEntries.cents})`,
        paidAt: income.paidAt,
      })
      .from(ledgerEntries)
      .innerJoin(income, eq(income.id, ledgerEntries.incomeId))
      .where(eq(ledgerEntries.projectId, projectId))
      .groupBy(income.id, ledgerEntries.currency)
      .orderBy(asc(income.paidAt), asc(income.id));
    return rows.map((row) => ({ ...row, cents: Number(row.cents) }));
  }

  async totals(projectId: string, range: MoneyRange): Promise<EntryTotal[]> {
    const conditions: SQL[] = [eq(ledgerEntries.projectId, projectId)];
    if (range.from !== null) conditions.push(gte(ledgerEntries.occurredAt, range.from));
    if (range.to !== null) conditions.push(lt(ledgerEntries.occurredAt, range.to));
    const rows = await this.#uow
      .executor()
      .select({
        currency: ledgerEntries.currency,
        kind: ledgerEntries.kind,
        incomeKind: income.kind,
        sourceKey: income.sourceKey,
        refCode: income.refCode,
        memberId: ledgerEntries.memberId,
        cents: sql<string>`sum(${ledgerEntries.cents})`,
        entries: sql<number>`count(*)::int`,
      })
      .from(ledgerEntries)
      .leftJoin(income, eq(income.id, ledgerEntries.incomeId))
      .where(and(...conditions))
      .groupBy(
        ledgerEntries.currency,
        ledgerEntries.kind,
        income.kind,
        income.sourceKey,
        income.refCode,
        ledgerEntries.memberId,
      );
    return rows.map((row) => ({ ...row, cents: Number(row.cents) })).sort(compareTotals);
  }

  async referrals(refs: readonly ReferralRef[]): Promise<ReferralCount[]> {
    if (refs.length === 0) return [];
    const rows = await this.#uow
      .executor()
      .select({
        projectId: income.projectId,
        refCode: income.refCode,
        incomeKind: income.kind,
        payments: sql<number>`count(*)::int`,
      })
      .from(income)
      .innerJoin(ledgerEntries, eq(ledgerEntries.incomeId, income.id))
      .where(
        and(
          eq(ledgerEntries.kind, 'income'),
          or(
            ...refs.map(({ projectId, refCode }) =>
              and(eq(income.projectId, projectId), eq(income.refCode, refCode)),
            ),
          ),
        ),
      )
      .groupBy(income.projectId, income.refCode, income.kind)
      .orderBy(asc(income.projectId), asc(income.refCode), asc(income.kind));
    return rows.flatMap(({ refCode, ...row }) => (refCode === null ? [] : [{ ...row, refCode }]));
  }
}

/** Reconciliations in Postgres. */
export class PostgresReconciliationRepository implements ReconciliationRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(reconciliation: Reconciliation): Promise<void> {
    await this.#uow.executor().insert(reconciliations).values(reconciliation);
  }

  async list(projectId: string, query: ReconciliationQuery): Promise<Reconciliation[]> {
    const { before, limit } = query;
    const conditions: SQL[] = [eq(reconciliations.projectId, projectId)];
    if (before !== null) {
      conditions.push(olderThan(reconciliations.createdAt, reconciliations.id, before));
    }
    const rows: ReconciliationRow[] = await this.#uow
      .executor()
      .select()
      .from(reconciliations)
      .where(and(...conditions))
      .orderBy(desc(reconciliations.createdAt), desc(reconciliations.id))
      .limit(limit + 1);
    return rows;
  }

  async since(since: Date, limit: number): Promise<Reconciliation[]> {
    const rows: ReconciliationRow[] = await this.#uow
      .executor()
      .select()
      .from(reconciliations)
      .where(gte(reconciliations.createdAt, since))
      .orderBy(asc(reconciliations.createdAt), asc(reconciliations.id))
      .limit(limit);
    return rows;
  }
}
