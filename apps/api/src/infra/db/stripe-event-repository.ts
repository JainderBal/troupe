import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type {
  NewStripeEvent,
  StoredStripeEvent,
  StripeEventAttempt,
  StripeEventRepository,
} from '../../repositories/stripe-events.js';
import { stripeEvents } from './schema/stripe-events.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type StripeEventRow = typeof stripeEvents.$inferSelect;

export class PostgresStripeEventRepository implements StripeEventRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(event: NewStripeEvent): Promise<boolean> {
    const tx = this.#uow.transaction('StripeEventRepository.insert');
    const inserted = await tx
      .insert(stripeEvents)
      .values({ ...event, status: 'pending', attempts: 0 })
      .onConflictDoNothing({ target: stripeEvents.id })
      .returning({ id: stripeEvents.id });
    return inserted.length > 0;
  }

  async get(id: string): Promise<StoredStripeEvent | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(stripeEvents)
      .where(eq(stripeEvents.id, id));
    return row ? toStoredStripeEvent(row) : null;
  }

  async recordAttempt(id: string, attempt: StripeEventAttempt): Promise<void> {
    const attempts = sql`${stripeEvents.attempts} + 1`;
    await this.#uow
      .executor()
      .update(stripeEvents)
      .set(
        attempt.status === 'failed'
          ? { attempts, status: attempt.final ? 'failed' : 'pending', lastError: attempt.error }
          : { attempts, status: attempt.status, processedAt: attempt.at },
      )
      .where(eq(stripeEvents.id, id));
  }

  async purgeFinishedBefore(before: Date): Promise<number> {
    const result = await this.#uow
      .executor()
      .delete(stripeEvents)
      .where(
        and(
          inArray(stripeEvents.status, ['processed', 'ignored']),
          lt(stripeEvents.processedAt, before),
        ),
      );
    return result.rowCount ?? 0;
  }
}

function toStoredStripeEvent(row: StripeEventRow): StoredStripeEvent {
  return {
    id: row.id,
    endpoint: row.endpoint,
    type: row.type,
    account: row.account,
    payload: row.payload,
    createdAt: row.createdAt,
    receivedAt: row.receivedAt,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    processedAt: row.processedAt,
  };
}
