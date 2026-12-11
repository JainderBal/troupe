import { and, asc, eq } from 'drizzle-orm';
import type { Offer } from '../../domain/offers.js';
import type { OfferRepository } from '../../repositories/offers.js';
import { offers } from './schema/offers.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type OfferRow = typeof offers.$inferSelect;

function toOffer({ saleLimit, ...row }: OfferRow): Offer {
  return { ...row, limit: saleLimit };
}

/** Offers in Postgres. */
export class PostgresOfferRepository implements OfferRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(offerId: string, options: { forUpdate?: boolean } = {}): Promise<Offer | null> {
    const query = this.#uow.executor().select().from(offers).where(eq(offers.id, offerId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row === undefined ? null : toOffer(row);
  }

  async list(projectId: string): Promise<Offer[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(offers)
      .where(eq(offers.projectId, projectId))
      .orderBy(asc(offers.createdAt), asc(offers.id));
    return rows.map(toOffer);
  }

  async insert({ limit, ...offer }: Offer): Promise<void> {
    await this.#uow
      .transaction('OfferRepository.insert')
      .insert(offers)
      .values({ ...offer, saleLimit: limit });
  }

  async update(offer: Offer): Promise<void> {
    const updated = await this.#uow
      .transaction('OfferRepository.update')
      .update(offers)
      .set({
        status: offer.status,
        title: offer.title,
        description: offer.description,
        priceCents: offer.priceCents,
        thankYouUrl: offer.thankYouUrl,
        sourceKey: offer.sourceKey,
        saleLimit: offer.limit,
        currency: offer.currency,
        activatedAt: offer.activatedAt,
        archivedAt: offer.archivedAt,
        version: offer.version,
        updatedAt: offer.updatedAt,
      })
      .where(eq(offers.id, offer.id))
      .returning({ id: offers.id });
    if (updated.length !== 1) throw new Error(`Offer ${offer.id} is not stored.`);
  }

  async recordSync(offer: Offer): Promise<boolean> {
    if (offer.syncedVersion === null)
      throw new Error(`Offer ${offer.id} was synced to no version.`);
    const updated = await this.#uow
      .transaction('OfferRepository.recordSync')
      .update(offers)
      .set({
        stripeProductId: offer.stripeProductId,
        stripePriceId: offer.stripePriceId,
        stripePriceCents: offer.stripePriceCents,
        syncedVersion: offer.syncedVersion,
      })
      .where(and(eq(offers.id, offer.id), eq(offers.version, offer.syncedVersion)))
      .returning({ id: offers.id });
    return updated.length === 1;
  }
}
