import type { Offer } from '../../domain/offers.js';
import type { OfferRepository } from '../offers.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

function byAge(a: Offer, b: Offer): number {
  const at = a.createdAt.getTime() - b.createdAt.getTime();
  if (at !== 0) return at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Offers in the memory store. */
export class MemoryOfferRepository implements OfferRepository {
  readonly #rows: MemoryTable<Offer>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'offers');
    this.#uow = uow;
  }

  get(offerId: string): Promise<Offer | null> {
    return Promise.resolve(this.#rows.get(offerId));
  }

  list(projectId: string): Promise<Offer[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.projectId === projectId)
        .sort(byAge),
    );
  }

  insert(offer: Offer): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('OfferRepository.insert'));
    }
    this.#rows.insert(offer);
    return Promise.resolve();
  }

  update(offer: Offer): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('OfferRepository.update'));
    }
    const current = this.#rows.get(offer.id);
    if (current === null) return Promise.reject(new Error(`Offer ${offer.id} is not stored.`));
    // Like Postgres: what Stripe has for it changes only through `recordSync`.
    this.#rows.update({
      ...offer,
      stripeProductId: current.stripeProductId,
      stripePriceId: current.stripePriceId,
      stripePriceCents: current.stripePriceCents,
      syncedVersion: current.syncedVersion,
    });
    return Promise.resolve();
  }

  recordSync(offer: Offer): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('OfferRepository.recordSync'));
    }
    const current = this.#rows.get(offer.id);
    if (current === null || current.version !== offer.syncedVersion) return Promise.resolve(false);
    return Promise.resolve(
      this.#rows.update({
        ...current,
        stripeProductId: offer.stripeProductId,
        stripePriceId: offer.stripePriceId,
        stripePriceCents: offer.stripePriceCents,
        syncedVersion: offer.syncedVersion,
      }),
    );
  }
}
