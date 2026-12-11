import type { OfferTally } from '../../domain/offers.js';
import { holdsQuantity, type Purchase } from '../../domain/purchases.js';
import type { PurchaseRepository } from '../purchases.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Purchases in the memory store. */
export class MemoryPurchaseRepository implements PurchaseRepository {
  readonly #rows: MemoryTable<Purchase>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'purchases');
    this.#uow = uow;
  }

  get(purchaseId: string): Promise<Purchase | null> {
    return Promise.resolve(this.#rows.get(purchaseId));
  }

  insert(purchase: Purchase): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PurchaseRepository.insert'));
    }
    this.#rows.insert(purchase);
    return Promise.resolve();
  }

  update(purchase: Purchase): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PurchaseRepository.update'));
    }
    const current = this.#rows.get(purchase.id);
    if (current === null) {
      return Promise.reject(new Error(`Purchase ${purchase.id} is not stored.`));
    }
    // Like Postgres: only its Checkout, status and times change.
    this.#rows.update({ ...current, ...purchase, quantity: current.quantity });
    return Promise.resolve();
  }

  tally(projectId: string, at: Date): Promise<ReadonlyMap<string, OfferTally>> {
    const tallies = new Map<string, OfferTally>();
    for (const purchase of this.#rows.all()) {
      if (purchase.projectId !== projectId || !holdsQuantity(purchase, at)) continue;
      const { sold, held } = tallies.get(purchase.offerId) ?? { sold: 0, held: 0 };
      tallies.set(
        purchase.offerId,
        purchase.status === 'paid'
          ? { sold: sold + purchase.quantity, held }
          : { sold, held: held + purchase.quantity },
      );
    }
    return Promise.resolve(tallies);
  }
}
