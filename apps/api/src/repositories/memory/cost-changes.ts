import type { CostChange } from '../../domain/cost-changes.js';
import { type CostChangeRepository, changesInOrder } from '../cost-changes.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const COST_CHANGES = 'cost_changes';

/** Each cost's history in the memory store. */
export class MemoryCostChangeRepository implements CostChangeRepository {
  readonly #rows: MemoryTable<CostChange>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, COST_CHANGES);
    this.#uow = uow;
  }

  insert(change: CostChange): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CostChangeRepository.insert'));
    }
    this.#rows.insert(change);
    return Promise.resolve();
  }

  ofCost(costId: string): Promise<CostChange[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((change) => change.costId === costId)
        .sort(changesInOrder),
    );
  }
}
