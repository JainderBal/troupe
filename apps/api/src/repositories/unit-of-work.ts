import type { Logger } from '../ports/logger.js';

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
  /**
   * Calls `callback` once the current unit has committed: after the outermost `run`'s work, outside
   * the unit, before that `run` returns. A unit that rolls back drops its callbacks, and so does an
   * attempt that is retried. Outside a unit the callback runs at once.
   *
   * Callbacks are quick and synchronous (they hand work to something in memory). One that throws
   * is logged as `after-commit callback failed`; the rest still run and the unit's result stands.
   */
  afterCommit(callback: () => void): void;
}

/** A programming error: an operation that needs a transaction ran outside `uow.run`. */
export class UnitOfWorkRequiredError extends Error {
  constructor(operation: string) {
    super(`${operation} must run inside uow.run().`);
    this.name = 'UnitOfWorkRequiredError';
  }
}

/** Runs after-commit callbacks in order; one that throws is logged and does not stop the rest. */
export function runAfterCommit(callbacks: readonly (() => void)[], logger: Logger): void {
  for (const callback of callbacks) {
    try {
      callback();
    } catch (error) {
      logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        'after-commit callback failed',
      );
    }
  }
}
