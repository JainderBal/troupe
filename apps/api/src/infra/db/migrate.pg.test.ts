import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { useTestDatabase } from '../../testing/postgres.js';
import { withClient } from '../../testing/postgres-admin.js';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';

// Empty, not the template: the template already holds the real migrations.
const testDatabase = useTestDatabase({ empty: true });
const fixture = fileURLToPath(new URL('../../../test/fixtures/migrations', import.meta.url));
const empty = mkdtempSync(join(tmpdir(), 'troupe-no-migrations-'));
afterAll(() => rmSync(empty, { recursive: true, force: true }));

describe('runMigrations', () => {
  it('points at apps/api/drizzle by default', () => {
    expect(MIGRATIONS_FOLDER.endsWith(join('apps', 'api', 'drizzle'))).toBe(true);
  });

  it('skips cleanly when there are no migrations yet', async () => {
    const logger = new MemoryLogger();
    expect(await runMigrations({ url: testDatabase.url, logger, folder: empty })).toEqual({
      applied: 0,
    });
    expect(logger.find('no migrations to run')).toBeDefined();
  });

  it('applies pending migrations once, even when instances start together', async () => {
    const logger = new MemoryLogger();
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        runMigrations({ url: testDatabase.url, logger, folder: fixture }),
      ),
    );
    expect(results.map((result) => result.applied).sort()).toEqual([0, 0, 1]);

    const rows = await withClient(testDatabase.url, (client) =>
      client.query<{ id: number }>('select id from migration_probe'),
    );
    expect(rows.rows).toEqual([{ id: 1 }]);

    expect(await runMigrations({ url: testDatabase.url, logger, folder: fixture })).toEqual({
      applied: 0,
    });
    expect(logger.find('migrations up to date')).toBeDefined();
  });

  it('releases its lock when a migration fails', async () => {
    const broken = mkdtempSync(join(tmpdir(), 'troupe-broken-migrations-'));
    try {
      cpSync(fixture, broken, { recursive: true });
      writeFileSync(join(broken, '0001_broken.sql'), 'this is not sql;');
      const journalPath = join(broken, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: object[] };
      journal.entries.push({
        idx: 1,
        version: '7',
        when: 1767312000000,
        tag: '0001_broken',
        breakpoints: true,
      });
      writeFileSync(journalPath, JSON.stringify(journal));

      const logger = new MemoryLogger();
      await expect(
        runMigrations({ url: testDatabase.url, logger, folder: broken }),
      ).rejects.toThrow();
      // Had the advisory lock leaked, this second run would wait forever.
      await expect(
        runMigrations({ url: testDatabase.url, logger, folder: fixture }),
      ).resolves.toMatchObject({ applied: expect.any(Number) as number });
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });
});
