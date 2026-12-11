import type { OfferTally } from '../domain/offers.js';
import type { Purchase } from '../domain/purchases.js';

/** Buyers' purchases of offers (#147): what sold, and what open Checkouts hold. */
export interface PurchaseRepository {
  /** The purchase; null when there is none by that id. With `forUpdate`, locks it until the unit ends. */
  get(purchaseId: string, options?: { readonly forUpdate?: boolean }): Promise<Purchase | null>;
  /** Keeps a new purchase. Only in a unit of work. */
  insert(purchase: Purchase): Promise<void>;
  /** Saves a purchase's Checkout and status. Only in a unit of work. */
  update(purchase: Purchase): Promise<void>;
  /**
   * What each of the project's offers sold, and what its open purchases hold at `at`
   * (`holdsQuantity`), in how many each bought, by offer. An offer nobody bought is left out.
   */
  tally(projectId: string, at: Date): Promise<ReadonlyMap<string, OfferTally>>;
}
