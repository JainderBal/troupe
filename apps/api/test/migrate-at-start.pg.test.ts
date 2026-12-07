import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from '../src/infra/db/migrate.js';
import { useTestDatabase } from '../src/testing/postgres.js';
import { type EntryProcess, listeningPort, logLines, startMain } from './support/main-process.js';

// An empty database, as on a host's first deploy.
const testDatabase = useTestDatabase({ empty: true });

const MIGRATIONS = (
  JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as {
    entries: unknown[];
  }
).entries.length;

describe('migrations at start', () => {
  it('run exactly once when two instances start together, before either takes traffic', async () => {
    const env = { NODE_ENV: 'test', LOG_LEVEL: 'info', PORT: '0', DATABASE_URL: testDatabase.url };
    const runs: EntryProcess[] = [startMain(env), startMain(env)];
    try {
      const ports = await Promise.all(runs.map((run) => listeningPort(run)));

      const applied = runs.map((run) => {
        const entries = logLines(run.output().stdout);
        const migrated = entries.findIndex((entry) => entry.msg === 'migrations up to date');
        expect(migrated).toBeGreaterThanOrEqual(0);
        expect(migrated).toBeLessThan(entries.findIndex((entry) => entry.msg === 'listening'));
        return entries[migrated]?.applied;
      });
      // One instance waited on the advisory lock, then found nothing left to do.
      expect(applied.sort()).toEqual([0, MIGRATIONS]);
      const recorded = await testDatabase.database.db.execute<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(recorded.rows).toEqual([{ count: MIGRATIONS }]);

      for (const port of ports) {
        const ready = await fetch(`http://127.0.0.1:${port}/readyz`);
        expect(ready.status).toBe(200);
      }

      for (const run of runs) run.child.kill('SIGTERM');
      const codes = await Promise.all(runs.map(async (run) => (await run.closed)[0]));
      expect(codes).toEqual([0, 0]);
    } finally {
      for (const run of runs) run.child.kill('SIGKILL');
    }
  }, 60_000);
});
