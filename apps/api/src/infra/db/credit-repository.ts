import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import type { Credit } from '../../domain/credits.js';
import type { CreditQuery, CreditRepository } from '../../repositories/credits.js';
import { credits } from './schema/credits.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Credits (#101) in Postgres. */
export class PostgresCreditRepository implements CreditRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async get(creditId: string, options: { forUpdate?: boolean } = {}): Promise<Credit | null> {
    const query = this.#uow.executor().select().from(credits).where(eq(credits.id, creditId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async listOf(userId: string, query: CreditQuery): Promise<Credit[]> {
    const conditions: SQL[] = [eq(credits.userId, userId)];
    if (!query.withHidden) conditions.push(eq(credits.hidden, false));
    if (query.after !== null) {
      conditions.push(
        sql`(${credits.releasedOn}, ${credits.id}) < (${query.after.releasedOn}::date, ${query.after.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(credits)
      .where(and(...conditions))
      .orderBy(desc(credits.releasedOn), desc(credits.id))
      .limit(query.limit + 1);
  }

  async insert(credit: Credit): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('CreditRepository.insert')
      .insert(credits)
      .values(credit)
      .onConflictDoNothing({ target: [credits.projectId, credits.userId] })
      .returning({ id: credits.id });
    return inserted.length === 1;
  }

  async update(credit: Credit): Promise<void> {
    const updated = await this.#uow
      .transaction('CreditRepository.update')
      .update(credits)
      .set({ hidden: credit.hidden, updatedAt: credit.updatedAt })
      .where(eq(credits.id, credit.id))
      .returning({ id: credits.id });
    if (updated.length !== 1) throw new Error(`Credit ${credit.id} is not stored.`);
  }

  async deleteOf(userId: string): Promise<number> {
    const deleted = await this.#uow
      .executor()
      .delete(credits)
      .where(eq(credits.userId, userId))
      .returning({ id: credits.id });
    return deleted.length;
  }
}
