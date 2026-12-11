import { and, eq, gt, or, sql } from 'drizzle-orm';
import type { OfferTally } from '../../domain/offers.js';
import { PURCHASE_HOLD_GRACE_MS, type Purchase } from '../../domain/purchases.js';
import type { PurchaseRepository } from '../../repositories/purchases.js';
import { purchases } from './schema/purchases.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Purchases in Postgres. */
export class PostgresPurchaseRepository implements PurchaseRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(purchaseId: string, options: { forUpdate?: boolean } = {}): Promise<Purchase | null> {
    const query = this.#uow.executor().select().from(purchases).where(eq(purchases.id, purchaseId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async insert(purchase: Purchase): Promise<void> {
    await this.#uow.transaction('PurchaseRepository.insert').insert(purchases).values(purchase);
  }

  async update(purchase: Purchase): Promise<void> {
    const updated = await this.#uow
      .transaction('PurchaseRepository.update')
      .update(purchases)
      .set({
        status: purchase.status,
        checkoutSessionId: purchase.checkoutSessionId,
        expiresAt: purchase.expiresAt,
        paidAt: purchase.paidAt,
        updatedAt: purchase.updatedAt,
      })
      .where(eq(purchases.id, purchase.id))
      .returning({ id: purchases.id });
    if (updated.length !== 1) throw new Error(`Purchase ${purchase.id} is not stored.`);
  }

  async tally(projectId: string, at: Date): Promise<ReadonlyMap<string, OfferTally>> {
    const rows = await this.#uow
      .executor()
      .select({
        offerId: purchases.offerId,
        sold: sql<number>`coalesce(sum(${purchases.quantity}) filter (where ${purchases.status} = 'paid'), 0)::int`,
        held: sql<number>`coalesce(sum(${purchases.quantity}) filter (where ${purchases.status} = 'open'), 0)::int`,
      })
      .from(purchases)
      .where(
        and(
          eq(purchases.projectId, projectId),
          or(
            eq(purchases.status, 'paid'),
            and(
              eq(purchases.status, 'open'),
              gt(purchases.expiresAt, new Date(at.getTime() - PURCHASE_HOLD_GRACE_MS)),
            ),
          ),
        ),
      )
      .groupBy(purchases.offerId);
    return new Map(rows.map(({ offerId, sold, held }) => [offerId, { sold, held }]));
  }
}
