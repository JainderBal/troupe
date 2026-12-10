import type {
  NewStripeEvent,
  StoredStripeEvent,
  StripeEventAttempt,
  StripeEventRepository,
} from '../stripe-events.js';
import { type Backlog, backlogOf } from '../../domain/system-status.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Stripe events in the memory store. */
export class MemoryStripeEventRepository implements StripeEventRepository {
  readonly #rows: MemoryTable<StoredStripeEvent>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'stripe_events');
    this.#uow = uow;
  }

  insert(event: NewStripeEvent): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('StripeEventRepository.insert'));
    }
    if (this.#rows.get(event.id) !== null) return Promise.resolve(false);
    this.#rows.insert({
      ...event,
      status: 'pending',
      attempts: 0,
      lastError: null,
      processedAt: null,
    });
    return Promise.resolve(true);
  }

  get(id: string): Promise<StoredStripeEvent | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  recordAttempt(id: string, attempt: StripeEventAttempt): Promise<void> {
    const event = this.#rows.get(id);
    if (event === null) return Promise.resolve();
    const attempts = event.attempts + 1;
    this.#rows.update(
      attempt.status === 'failed'
        ? {
            ...event,
            attempts,
            status: attempt.final ? 'failed' : 'pending',
            lastError: attempt.error,
          }
        : { ...event, attempts, status: attempt.status, processedAt: attempt.at },
    );
    return Promise.resolve();
  }

  purgeFinishedBefore(before: Date): Promise<number> {
    const finished = this.#rows
      .all()
      .filter(
        ({ status, processedAt }) =>
          (status === 'processed' || status === 'ignored') &&
          processedAt !== null &&
          processedAt.getTime() < before.getTime(),
      );
    for (const { id } of finished) this.#rows.delete(id);
    return Promise.resolve(finished.length);
  }

  backlog(): Promise<{ readonly pending: Backlog; readonly failed: number }> {
    const rows = this.#rows.all();
    return Promise.resolve({
      pending: backlogOf(
        rows.filter((row) => row.status === 'pending').map((row) => row.receivedAt),
      ),
      failed: rows.filter((row) => row.status === 'failed').length,
    });
  }
}
