import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, inject } from 'vitest';
import { createPostgresDatabase, type PostgresDatabase } from '../infra/db/database.js';
import { silentLogger } from './memory-logger.js';
import {
  createDatabaseFromTemplate,
  databaseUrl,
  dropDatabase,
  withClient,
} from './postgres-admin.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Set by test/setup/postgres.ts for the Postgres suites. */
    postgres: { adminUrl: string; template: string };
  }
}

export interface TestDatabase {
  /** Connection URL of this file's database. */
  readonly url: string;
  /** The pool and Drizzle instance. Available inside tests and hooks only. */
  readonly database: PostgresDatabase;
}

export interface TestDatabaseOptions {
  /** Start from an empty database instead of the migrated template, to test migrations. */
  readonly empty?: boolean;
}

/**
 * Gives the calling test file its own database: cloned from the migrated template before the
 * file's tests, dropped after them. Files run in parallel without sharing any rows.
 */
export function useTestDatabase(options: TestDatabaseOptions = {}): TestDatabase {
  const { adminUrl, template } = inject('postgres');
  const name = `troupe_test_${randomUUID().replaceAll('-', '')}`;
  const url = databaseUrl(adminUrl, name);
  let database: PostgresDatabase | undefined;

  beforeAll(async () => {
    if (options.empty) {
      await withClient(adminUrl, (client) => client.query(`create database ${name}`));
    } else {
      await createDatabaseFromTemplate(adminUrl, name, template);
    }
    database = createPostgresDatabase({ url, logger: silentLogger });
  });

  afterAll(async () => {
    await database?.close();
    await dropDatabase(adminUrl, name);
  });

  return {
    url,
    get database() {
      if (!database) throw new Error('useTestDatabase: the database exists inside tests only.');
      return database;
    },
  };
}
