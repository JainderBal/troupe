import {
  holdingsOf,
  type Holding,
  type Income,
  type LedgerEntry,
  type LedgerEntryKind,
  type Reconciliation,
} from '../../domain/ledger.js';
import { compareTotals, type EntryTotal, type MoneyRange } from '../../domain/money-summary.js';
import type { Currency } from '../../domain/money.js';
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
} from '../ledger.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Whether a row comes after `position`, newest first: older, or as old with a lower id. */
function after(time: Date, id: string, position: TimePosition): boolean {
  const difference = time.getTime() - position.createdAt.getTime();
  return difference < 0 || (difference === 0 && id < position.id);
}

/** Newest first, then the higher id first. */
function newestFirst(a: { time: Date; id: string }, b: { time: Date; id: string }): number {
  return b.time.getTime() - a.time.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** What payouts sent, repaid and took back (#40), which they pay out of. */
const PAYOUT_KINDS: ReadonlySet<LedgerEntryKind> = new Set([
  'transfer',
  'transfer_reversal',
  'cost_repaid',
]);

function within(time: Date, from: Date | null, to: Date | null): boolean {
  return (from === null || time >= from) && (to === null || time < to);
}

/** Income in the memory store. */
export class MemoryIncomeRepository implements IncomeRepository {
  readonly #rows: MemoryTable<Income>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'income');
    this.#uow = uow;
  }

  insert(income: Income): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('IncomeRepository.insert'));
    }
    const taken = this.#rows
      .all()
      .some(
        (row) => row.paymentIntentId === income.paymentIntentId || row.chargeId === income.chargeId,
      );
    if (taken) return Promise.resolve(false);
    this.#rows.insert(income);
    return Promise.resolve(true);
  }

  get(projectId: string, incomeId: string): Promise<Income | null> {
    const row = this.#rows.get(incomeId);
    return Promise.resolve(row?.projectId === projectId ? row : null);
  }

  byCharge(chargeId: string): Promise<Income | null> {
    return Promise.resolve(this.#rows.all().find((row) => row.chargeId === chargeId) ?? null);
  }

  byPaymentIntent(paymentIntentId: string): Promise<Income | null> {
    return Promise.resolve(
      this.#rows.all().find((row) => row.paymentIntentId === paymentIntentId) ?? null,
    );
  }

  update(income: Income): Promise<void> {
    this.#rows.update(income);
    return Promise.resolve();
  }

  list(projectId: string, query: IncomeQuery): Promise<Income[]> {
    const { from, to, kind, sourceKey, refCode, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            within(row.paidAt, from, to) &&
            (kind === null || row.kind === kind) &&
            (sourceKey === null || row.sourceKey === sourceKey) &&
            (refCode === null || row.refCode === refCode) &&
            (before === null || after(row.paidAt, row.id, before)),
        )
        .sort((a, b) => newestFirst({ time: a.paidAt, id: a.id }, { time: b.paidAt, id: b.id }))
        .slice(0, limit + 1),
    );
  }

  exists(projectId: string): Promise<boolean> {
    return Promise.resolve(this.#rows.all().some((row) => row.projectId === projectId));
  }

  paidBy(email: string): Promise<Income[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.payerEmail?.toLowerCase() === email)
        .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || (a.id < b.id ? -1 : 1)),
    );
  }

  forgetPayer(email: string): Promise<number> {
    const theirs = this.#rows.all().filter((row) => row.payerEmail?.toLowerCase() === email);
    for (const row of theirs) this.#rows.update({ ...row, payerEmail: null });
    return Promise.resolve(theirs.length);
  }
}

/** The ledger in the memory store. */
export class MemoryLedgerRepository implements LedgerRepository {
  readonly #rows: MemoryTable<LedgerEntry>;
  readonly #income: MemoryTable<Income>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'ledger_entries');
    this.#income = new MemoryTable(store, 'income');
    this.#uow = uow;
  }

  append(entries: readonly LedgerEntry[]): Promise<LedgerEntry[]> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('LedgerRepository.append'));
    }
    const added: LedgerEntry[] = [];
    for (const entry of entries) {
      const held =
        entry.balanceTransactionId !== null &&
        this.#rows
          .all()
          .some(
            (row) =>
              row.balanceTransactionId === entry.balanceTransactionId && row.kind === entry.kind,
          );
      if (held) continue;
      this.#rows.insert(entry);
      added.push(entry);
    }
    return Promise.resolve(added);
  }

  list(projectId: string, query: LedgerQuery): Promise<LedgerEntry[]> {
    const { from, to, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            within(row.occurredAt, from, to) &&
            (before === null || after(row.occurredAt, row.id, before)),
        )
        .sort((a, b) =>
          newestFirst({ time: a.occurredAt, id: a.id }, { time: b.occurredAt, id: b.id }),
        )
        .slice(0, limit + 1),
    );
  }

  ofIncome(incomeId: string): Promise<LedgerEntry[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.incomeId === incomeId)
        .sort((a, b) =>
          newestFirst({ time: b.occurredAt, id: b.id }, { time: a.occurredAt, id: a.id }),
        ),
    );
  }

  holdings(projectId: string): Promise<Holding[]> {
    return Promise.resolve([
      ...holdingsOf(this.#rows.all().filter((row) => row.projectId === projectId)),
    ]);
  }

  paidOut(projectId: string): Promise<boolean> {
    return Promise.resolve(
      this.#rows.all().some((row) => row.projectId === projectId && row.kind === 'transfer'),
    );
  }

  payable(projectId: string): Promise<Holding[]> {
    return Promise.resolve([
      ...holdingsOf(
        this.#rows
          .all()
          .filter(
            (row) =>
              row.projectId === projectId && (row.incomeId !== null || PAYOUT_KINDS.has(row.kind)),
          ),
      ),
    ]);
  }

  incomeHeld(projectId: string): Promise<IncomeHeld[]> {
    const held = new Map<string, { currency: Currency; cents: number }>();
    for (const row of this.#rows.all()) {
      if (row.projectId !== projectId || row.incomeId === null) continue;
      const total = held.get(row.incomeId) ?? { currency: row.currency, cents: 0 };
      total.cents += row.cents;
      held.set(row.incomeId, total);
    }
    return Promise.resolve(
      this.#income
        .all()
        .filter((line) => held.has(line.id))
        .sort((a, b) => newestFirst({ time: b.paidAt, id: b.id }, { time: a.paidAt, id: a.id }))
        .map((line) => ({
          incomeId: line.id,
          agreementVersion: line.agreementVersion,
          currency: held.get(line.id)?.currency ?? line.currency,
          cents: held.get(line.id)?.cents ?? 0,
          paidAt: line.paidAt,
        })),
    );
  }

  totals(projectId: string, range: MoneyRange): Promise<EntryTotal[]> {
    const income = new Map(
      this.#income
        .all()
        .filter((line) => line.projectId === projectId)
        .map((line) => [line.id, line]),
    );
    const totals = new Map<string, EntryTotal>();
    for (const row of this.#rows.all()) {
      if (row.projectId !== projectId || !within(row.occurredAt, range.from, range.to)) continue;
      const line = row.incomeId === null ? undefined : income.get(row.incomeId);
      const group = {
        currency: row.currency,
        kind: row.kind,
        incomeKind: line?.kind ?? null,
        sourceKey: line?.sourceKey ?? null,
        refCode: line?.refCode ?? null,
        memberId: row.memberId,
      };
      const key = JSON.stringify(group);
      const total = totals.get(key);
      totals.set(key, {
        ...group,
        cents: (total?.cents ?? 0) + row.cents,
        entries: (total?.entries ?? 0) + 1,
      });
    }
    return Promise.resolve([...totals.values()].sort(compareTotals));
  }

  referrals(refs: readonly ReferralRef[]): Promise<ReferralCount[]> {
    const keyOf = (projectId: string, refCode: string | null) =>
      JSON.stringify([projectId, refCode]);
    const wanted = new Set(refs.map(({ projectId, refCode }) => keyOf(projectId, refCode)));
    const income = new Map(
      this.#income
        .all()
        .filter((line) => line.refCode !== null && wanted.has(keyOf(line.projectId, line.refCode)))
        .map((line) => [line.id, line]),
    );
    const counts = new Map<string, ReferralCount>();
    for (const row of this.#rows.all()) {
      const line =
        row.kind === 'income' && row.incomeId !== null ? income.get(row.incomeId) : undefined;
      if (line === undefined || line.refCode === null) continue;
      const key = JSON.stringify([line.projectId, line.refCode, line.kind]);
      counts.set(key, {
        projectId: line.projectId,
        refCode: line.refCode,
        incomeKind: line.kind,
        payments: (counts.get(key)?.payments ?? 0) + 1,
      });
    }
    return Promise.resolve(
      [...counts.values()].sort(
        (a, b) =>
          compareText(a.projectId, b.projectId) ||
          compareText(a.refCode, b.refCode) ||
          compareText(a.incomeKind, b.incomeKind),
      ),
    );
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reconciliations in the memory store. */
export class MemoryReconciliationRepository implements ReconciliationRepository {
  readonly #rows: MemoryTable<Reconciliation>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'reconciliations');
  }

  insert(reconciliation: Reconciliation): Promise<void> {
    this.#rows.insert(reconciliation);
    return Promise.resolve();
  }

  list(projectId: string, query: ReconciliationQuery): Promise<Reconciliation[]> {
    const { before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            (before === null || after(row.createdAt, row.id, before)),
        )
        .sort((a, b) =>
          newestFirst({ time: a.createdAt, id: a.id }, { time: b.createdAt, id: b.id }),
        )
        .slice(0, limit + 1),
    );
  }

  since(since: Date, limit: number): Promise<Reconciliation[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.createdAt.getTime() >= since.getTime())
        .sort((a, b) =>
          newestFirst({ time: b.createdAt, id: b.id }, { time: a.createdAt, id: a.id }),
        )
        .slice(0, limit),
    );
  }
}
