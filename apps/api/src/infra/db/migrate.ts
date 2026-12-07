import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { Logger } from '../../ports/logger.js';

/** `apps/api/drizzle`, from both `src/infra/db` and the built `dist/infra/db`. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../drizzle', import.meta.url));

/** Every instance takes this advisory lock, so only one of them migrates at a time. */
const MIGRATION_LOCK_KEY = 7_204_001;

export interface MigrationOptions {
  /** A direct (unpooled) URL: session advisory locks do not survive a transaction pooler. */
  readonly url: string;
  readonly logger: Logger;
  readonly folder?: string;
}

async function appliedCount(client: pg.Client): Promise<number> {
  // Two queries: Postgres resolves table names when it parses a statement, so one query that
  // mentions a missing table fails even in a branch that would not run.
  const table = await client.query<{ name: string | null }>(
    `select to_regclass('drizzle.__drizzle_migrations')::text as name`,
  );
  if (!table.rows[0]?.name) return 0;
  const result = await client.query<{ count: number }>(
    'select count(*)::int as count from drizzle.__drizzle_migrations',
  );
  return result.rows[0]?.count ?? 0;
}

/**
 * Applies pending SQL migrations from `folder` and returns how many ran. Safe to run from several
 * instances at once and at every start: applied migrations are skipped.
 */
export async function runMigrations(options: MigrationOptions): Promise<{ applied: number }> {
  const folder = options.folder ?? MIGRATIONS_FOLDER;
  if (!existsSync(join(folder, 'meta', '_journal.json'))) {
    options.logger.info({}, 'no migrations to run');
    return { applied: 0 };
  }

  const client = new pg.Client({
    connectionString: options.url,
    application_name: 'troupe-migrate',
  });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      const before = await appliedCount(client);
      await migrate(drizzle({ client }), { migrationsFolder: folder });
      const applied = (await appliedCount(client)) - before;
      options.logger.info({ applied }, 'migrations up to date');
      return { applied };
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}
