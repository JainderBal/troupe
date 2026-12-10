import type { Offer } from '../domain/offers.js';

/** Projects' offers (#38): what they sell once done. */
export interface OfferRepository {
  /** The offer; null when there is none by that id. With `forUpdate`, locks it until the unit ends. */
  get(offerId: string, options?: { readonly forUpdate?: boolean }): Promise<Offer | null>;
  /** The project's offers, archived ones included, oldest first. */
  list(projectId: string): Promise<Offer[]>;
  /** Keeps a new offer. Only in a unit of work. */
  insert(offer: Offer): Promise<void>;
  /** Saves an offer's fields. Only in a unit of work. */
  update(offer: Offer): Promise<void>;
  /**
   * Keeps what Stripe has for the offer: its product and price, made for `offer.syncedVersion`,
   * only while the offer is still at that version. False when it changed meanwhile: whatever
   * changed it asks Stripe again. Only in a unit of work.
   */
  recordSync(offer: Offer): Promise<boolean>;
}
