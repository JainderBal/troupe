export const ISOLATION_LEVELS = ['read committed', 'repeatable read', 'serializable'] as const;
export type IsolationLevel = (typeof ISOLATION_LEVELS)[number];

export interface UnitOptions {
  /**
   * Postgres isolation level. The default, read committed, plus `getForUpdate` row locks suits
   * most work. Use serializable when a decision reads rows that must not change underneath it.
   */
  readonly isolation?: IsolationLevel;
}

/**
 * Runs work atomically: all of its writes commit together, or none do.
 *
 * - A `run` inside another `run` joins the outer unit. There is no savepoint: the inner work
 *   commits or rolls back with the outer unit.
 * - Postgres retries the whole unit after a serialization failure or a deadlock, so the work must
 *   be safe to run again. Only database work belongs inside; external calls (Stripe, email,
 *   storage) happen in jobs or after `run` returns.
 * - Row locks (`getForUpdate` on repositories) only exist inside a unit.
 */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>, options?: UnitOptions): Promise<T>;
  /** True inside `run`. Adapters for external services use it to refuse calls inside a unit. */
  isActive(): boolean;
}

/** A programming error: an operation that needs a transaction ran outside `uow.run`. */
export class UnitOfWorkRequiredError extends Error {
  constructor(operation: string) {
    super(`${operation} must run inside uow.run().`);
    this.name = 'UnitOfWorkRequiredError';
  }
}
