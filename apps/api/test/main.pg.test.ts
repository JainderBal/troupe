import { describe, expect, it } from 'vitest';
import { JOBS } from '../src/jobs/index.js';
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

  it('runs the jobs and their schedules itself with RUN_WORKER, as on a host with no worker', async () => {
    const run = startMain({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      PORT: '0',
      DATABASE_URL: testDatabase.url,
      RUN_WORKER: 'true',
    });
    try {
      const port = await listeningPort(run);
      const started = logLines(run.output().stdout).find(
        (entry) => entry.msg === 'jobs run in this process',
      );
      expect(started?.jobs).toEqual(JOBS.map((job) => job.name));

      // A project's creation reaches its activity feed only through the outbox relay and a
      // consumer job: no worker runs here, so this process ran them.
      const api = `http://127.0.0.1:${port}/api/v1`;
      const created = await fetch(`${api}/projects`, {
        method: 'POST',
        headers: { 'X-Dev-User': 'ada', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Combined' }),
      });
      const { id } = (await created.json()) as { id: string };
      const activity = async () => {
        const response = await fetch(`${api}/projects/${id}/activity`, {
          headers: { 'X-Dev-User': 'ada' },
        });
        return ((await response.json()) as { items: { type: string }[] }).items;
      };
      for (let tries = 0; (await activity()).length === 0; tries += 1) {
        expect(tries).toBeLessThan(100);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect((await activity()).map(({ type }) => type)).toEqual(['project.created']);

      const schedules = await testDatabase.database.db.execute<{ name: string }>(
        'select name from pgboss.schedule order by name',
      );
      expect(schedules.rows.map(({ name }) => name)).toEqual(
        JOBS.filter((job) => job.cron !== undefined)
          .map((job) => job.name)
          .sort(),
      );

      run.child.kill('SIGTERM');
      const [code] = await run.closed;
      expect(code).toBe(0);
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
