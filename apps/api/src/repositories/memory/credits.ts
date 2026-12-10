import type { Credit } from '../../domain/credits.js';
import type { CreditPosition, CreditQuery, CreditRepository } from '../credits.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Latest release first, then newest: dates as `YYYY-MM-DD` and ids compare as text. */
function newestFirst(a: Credit, b: Credit): number {
  return compare(b.releasedOn, a.releasedOn) || compare(b.id, a.id);
}

function after(credit: Credit, position: CreditPosition): boolean {
  const day = compare(credit.releasedOn, position.releasedOn);
  return day < 0 || (day === 0 && credit.id < position.id);
}

/** Credits (#101) in the memory store. */
export class MemoryCreditRepository implements CreditRepository {
  readonly #rows: MemoryTable<Credit>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'credits');
    this.#uow = uow;
  }

  get(creditId: string): Promise<Credit | null> {
    return Promise.resolve(this.#rows.get(creditId));
  }

  listOf(userId: string, query: CreditQuery): Promise<Credit[]> {
    const { withHidden, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.userId === userId &&
            (withHidden || !row.hidden) &&
            (query.after === null || after(row, query.after)),
        )
        .sort(newestFirst)
        .slice(0, limit + 1),
    );
  }

  insert(credit: Credit): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CreditRepository.insert'));
    }
    // Like Postgres' unique index: one per person and project.
    const held = this.#rows
      .all()
      .some((row) => row.projectId === credit.projectId && row.userId === credit.userId);
    if (held) return Promise.resolve(false);
    this.#rows.insert(credit);
    return Promise.resolve(true);
  }

  update(credit: Credit): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CreditRepository.update'));
    }
    const current = this.#rows.get(credit.id);
    if (current === null) return Promise.reject(new Error(`Credit ${credit.id} is not stored.`));
    // Like Postgres: only whether it is hidden changes.
    this.#rows.update({ ...current, hidden: credit.hidden, updatedAt: credit.updatedAt });
    return Promise.resolve();
  }

  deleteOf(userId: string): Promise<number> {
    const theirs = this.#rows.all().filter((row) => row.userId === userId);
    for (const { id } of theirs) this.#rows.delete(id);
    return Promise.resolve(theirs.length);
  }
}
