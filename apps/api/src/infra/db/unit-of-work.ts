import { AsyncLocalStorage } from 'node:async_hooks';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import type { Logger } from '../../ports/logger.js';
import {
  type UnitOfWork,
  UnitOfWorkRequiredError,
  type UnitOptions,
} from '../../repositories/unit-of-work.js';
import type { Database, Schema } from './database.js';
import { SQLSTATE, sqlStateOf } from './errors.js';

/** What Postgres repositories query through: the unit's transaction inside `run`, else the pool. */
export type Executor = PgDatabase<NodePgQueryResultHKT, Schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const RETRYABLE: ReadonlySet<string> = new Set([
  SQLSTATE.serializationFailure,
  SQLSTATE.deadlockDetected,
]);

export interface PostgresUnitOfWorkOptions {
  /** Attempts in total, including the first. Default 5. */
  readonly maxAttempts?: number;
  /** Pause before retry number `attempt` (1-based). Default: 10 ms doubling, plus jitter. */
  readonly backoffMs?: (attempt: number) => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const defaultBackoff = (attempt: number) => 10 * 2 ** attempt + Math.random() * 10;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The Postgres unit of work. The transaction lives in AsyncLocalStorage, so repositories find it
 * through `executor()` without it being passed around, and a nested `run` joins it. Serialization
 * failures (40001) and deadlocks (40P01) roll back and run the whole unit again.
 */
export class PostgresUnitOfWork implements UnitOfWork {
  readonly #db: Database;
  readonly #logger: Logger;
  readonly #context = new AsyncLocalStorage<Transaction>();
  readonly #maxAttempts: number;
  readonly #backoffMs: (attempt: number) => number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(db: Database, logger: Logger, options: PostgresUnitOfWorkOptions = {}) {
    this.#db = db;
    this.#logger = logger;
    this.#maxAttempts = options.maxAttempts ?? 5;
    this.#backoffMs = options.backoffMs ?? defaultBackoff;
    this.#sleep = options.sleep ?? defaultSleep;
  }

  isActive(): boolean {
    return this.#context.getStore() !== undefined;
  }

  executor(): Executor {
    return this.#context.getStore() ?? this.#db;
  }

  /** The unit's transaction, for statements that only make sense in one (row locks). */
  transaction(operation: string): Executor {
    const transaction = this.#context.getStore();
    if (!transaction) throw new UnitOfWorkRequiredError(operation);
    return transaction;
  }

  async run<T>(work: () => Promise<T>, options: UnitOptions = {}): Promise<T> {
    if (this.isActive()) return work();

    const isolationLevel = options.isolation ?? 'read committed';
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#db.transaction((tx) => this.#context.run(tx, work), { isolationLevel });
      } catch (error) {
        const code = sqlStateOf(error);
        if (code === undefined || !RETRYABLE.has(code) || attempt >= this.#maxAttempts) throw error;
        this.#logger.warn({ attempt, code }, 'unit of work conflicted; retrying');
        await this.#sleep(this.#backoffMs(attempt));
      }
    }
  }
}
