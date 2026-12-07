import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import type { Logger } from '../../ports/logger.js';
import {
  type IsolationLevel,
  runAfterCommit,
  type UnitOfWork,
  UnitOfWorkRequiredError,
  type UnitOptions,
} from '../../repositories/unit-of-work.js';
import type { Database, Schema } from './database.js';
import { SQLSTATE, sqlStateOf } from './errors.js';
import * as schema from './schema/index.js';

/** What Postgres repositories query through: the unit's transaction inside `run`, else the pool. */
export type Executor = PgDatabase<NodePgQueryResultHKT, Schema>;

/** The connection a unit runs on, for SQL that does not go through Drizzle. */
export interface TransactionClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface ActiveUnit {
  readonly client: pg.PoolClient;
  readonly db: Executor;
  readonly committed: (() => void)[];
}

const RETRYABLE: ReadonlySet<string> = new Set([
  SQLSTATE.serializationFailure,
  SQLSTATE.deadlockDetected,
]);

const BEGIN: Readonly<Record<IsolationLevel, string>> = {
  'read committed': 'begin isolation level read committed',
  'repeatable read': 'begin isolation level repeatable read',
  serializable: 'begin isolation level serializable',
};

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
 * The Postgres unit of work. Each unit checks out one pooled connection and runs its transaction
 * there; the unit lives in AsyncLocalStorage, so repositories find it through `executor()` without
 * it being passed around, and a nested `run` joins it. Serialization failures (40001) and deadlocks
 * (40P01) roll back and run the whole unit again.
 *
 * SQL that does not go through Drizzle joins the transaction through `currentClient()`: pg-boss
 * inserts jobs on it, so a job enqueued in a unit exists only if the unit commits.
 */
export class PostgresUnitOfWork implements UnitOfWork {
  readonly #db: Database;
  readonly #logger: Logger;
  readonly #context = new AsyncLocalStorage<ActiveUnit>();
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
    return this.#context.getStore()?.db ?? this.#db;
  }

  /** The unit's transaction, for statements that only make sense in one (row locks). */
  transaction(operation: string): Executor {
    const unit = this.#context.getStore();
    if (!unit) throw new UnitOfWorkRequiredError(operation);
    return unit.db;
  }

  /** The current unit's connection, or undefined outside a unit. */
  currentClient(): TransactionClient | undefined {
    return this.#context.getStore()?.client;
  }

  afterCommit(callback: () => void): void {
    const unit = this.#context.getStore();
    if (unit) unit.committed.push(callback);
    else runAfterCommit([callback], this.#logger);
  }

  async run<T>(work: () => Promise<T>, options: UnitOptions = {}): Promise<T> {
    if (this.isActive()) return work();

    const begin = BEGIN[options.isolation ?? 'read committed'];
    for (let attempt = 1; ; attempt += 1) {
      let outcome: { value: T; committed: readonly (() => void)[] };
      try {
        outcome = await this.#attempt(work, begin);
      } catch (error) {
        const code = sqlStateOf(error);
        if (code === undefined || !RETRYABLE.has(code) || attempt >= this.#maxAttempts) throw error;
        this.#logger.warn({ attempt, code }, 'unit of work conflicted; retrying');
        await this.#sleep(this.#backoffMs(attempt));
        continue;
      }
      runAfterCommit(outcome.committed, this.#logger);
      return outcome.value;
    }
  }

  /** One attempt: begin, the work, commit; any error rolls back and is rethrown. */
  async #attempt<T>(
    work: () => Promise<T>,
    begin: string,
  ): Promise<{ value: T; committed: readonly (() => void)[] }> {
    const client = await this.#db.$client.connect();
    let broken: Error | undefined;
    // The pool stops listening for errors on a client it hands out, and an unhandled `error` event
    // would crash the process. A connection that drops mid-unit is noted here instead.
    const onError = (error: Error) => {
      broken = error;
    };
    client.on('error', onError);
    try {
      await client.query(begin);
      const unit: ActiveUnit = {
        client,
        db: drizzle({ client, schema, casing: 'snake_case' }),
        committed: [],
      };
      const value = await this.#context.run(unit, work);
      await client.query('commit');
      return { value, committed: unit.committed };
    } catch (error) {
      // After a failed commit there is no transaction left, and this rollback only warns.
      const failed = await rollback(client);
      broken ??= failed;
      throw error;
    } finally {
      client.off('error', onError);
      // A connection that dropped or could not roll back is closed, not returned to the pool.
      client.release(broken);
    }
  }
}

/** Rolls back, and returns the error if that failed too: the connection is then unusable. */
async function rollback(client: pg.PoolClient): Promise<Error | undefined> {
  try {
    await client.query('rollback');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}
