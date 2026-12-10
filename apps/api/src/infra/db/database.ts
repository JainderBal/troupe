import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { HealthCheck } from '../../ports/health.js';
import type { Logger } from '../../ports/logger.js';
import type { Telemetry } from '../../ports/telemetry.js';
import * as schema from './schema/index.js';
import { tracedClient } from './traced-client.js';

export type Schema = typeof schema;
/** Drizzle over the pool; `$client` is the pool itself, where units check out connections. */
export type Database = NodePgDatabase<Schema> & { $client: pg.Pool };

export interface PostgresDatabaseOptions {
  /** Pooled connection URL (`DATABASE_URL`). */
  readonly url: string;
  readonly logger: Logger;
  readonly maxConnections?: number;
  readonly applicationName?: string;
  /** Traces the queries made inside a span, a request's or a job's (#59); none by default. */
  readonly telemetry?: Telemetry;
}

export interface PostgresDatabase {
  readonly db: Database;
  /** Registered with `/readyz`: the database answers a trivial query. */
  readonly healthCheck: HealthCheck;
  /** Waits for checked-out clients and closes the pool. Safe to call twice. */
  close(): Promise<void>;
}

export function createPostgresDatabase(options: PostgresDatabaseOptions): PostgresDatabase {
  const pool = new pg.Pool({
    connectionString: options.url,
    max: options.maxConnections ?? 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    application_name: options.applicationName ?? 'troupe-api',
    ...(options.telemetry === undefined ? {} : { Client: tracedClient(options.telemetry) }),
  });
  // An idle client can lose its connection (database restart, network blip). Without a listener
  // the error would crash the process; the pool replaces the client on the next checkout.
  pool.on('error', (error) => {
    options.logger.error({ err: error.message }, 'idle database connection failed');
  });

  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  let closed: Promise<void> | undefined;
  return {
    db,
    healthCheck: {
      name: 'database',
      check: async () => {
        await pool.query('select 1');
      },
    },
    close: () => (closed ??= pool.end()),
  };
}
