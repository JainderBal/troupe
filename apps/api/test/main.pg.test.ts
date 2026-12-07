import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../src/testing/postgres.js';
import { listeningPort, logLines, startMain } from './support/main-process.js';

const testDatabase = useTestDatabase();

describe('main with Postgres', () => {
  it('migrates before listening, reports the database as ready, and closes on SIGTERM', async () => {
    const run = startMain({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      PORT: '0',
      DATABASE_URL: testDatabase.url,
    });
    try {
      const port = await listeningPort(run);
      const messages = () => logLines(run.output().stdout).map((entry) => entry.msg);
      const migrated = messages().findIndex((message) => /migrations/.test(String(message)));
      expect(migrated).toBeGreaterThanOrEqual(0);
      expect(migrated).toBeLessThan(messages().indexOf('listening'));

      const ready = await fetch(`http://127.0.0.1:${port}/readyz`);
      expect(await ready.json()).toEqual({
        status: 'ready',
        checks: [{ name: 'database', status: 'ok' }],
      });

      run.child.kill('SIGTERM');
      const [code] = await run.closed;
      expect(code).toBe(0);
      expect(run.output().stdout).not.toContain(testDatabase.url);
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 30_000);

  it('exits 1 without listening when migrations cannot run', async () => {
    const unreachable = new URL(testDatabase.url);
    unreachable.port = '1';
    const run = startMain({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      PORT: '0',
      DATABASE_URL: unreachable.toString(),
    });
    const [code] = await run.closed;
    expect(code).toBe(1);
    const messages = logLines(run.output().stdout).map((entry) => entry.msg);
    expect(messages).toContain('migrations failed');
    expect(messages).not.toContain('listening');
  }, 30_000);
});
