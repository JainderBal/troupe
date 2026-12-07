import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../../src/infra/db/migrate.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import {
  databaseUrl,
  dropDatabase,
  TEMPLATE_DATABASE,
  withClient,
} from '../../src/testing/postgres-admin.js';
import { TEST_FIXTURE_SQL } from '../persistence/sample.js';

/**
 * Global setup for the Postgres suites. It starts one Postgres 16 container (or uses
 * TEST_DATABASE_URL, for example the docker compose database), builds a template database with
 * every migration plus the test fixture tables, and tells the test files where it is.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  let container: StartedPostgreSqlContainer | undefined;
  let adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    adminUrl = container.getConnectionUri();
  }

  await dropDatabase(adminUrl, TEMPLATE_DATABASE);
  await withClient(adminUrl, (client) => client.query(`create database ${TEMPLATE_DATABASE}`));
  const templateUrl = databaseUrl(adminUrl, TEMPLATE_DATABASE);
  await runMigrations({ url: templateUrl, logger: silentLogger });
  await withClient(templateUrl, (client) => client.query(TEST_FIXTURE_SQL));

  project.provide('postgres', { adminUrl, template: TEMPLATE_DATABASE });

  return async () => {
    if (container) await container.stop();
    else await dropDatabase(adminUrl, TEMPLATE_DATABASE);
  };
}
