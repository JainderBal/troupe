import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createContainer } from './container.js';
import { PostgresIdempotencyStore } from './infra/db/idempotency-store.js';
import { PgBossJobQueue } from './infra/db/job-queue.js';
import { testConfig } from './testing/config.js';
import { MemoryLogger } from './testing/memory-logger.js';
import { useTestDatabase } from './testing/postgres.js';

const testDatabase = useTestDatabase();

describe('createContainer with Postgres', () => {
  it('registers a database readiness check and closes the pool', async () => {
    const container = createContainer(testConfig({ DATABASE_URL: testDatabase.url }), {
      logger: new MemoryLogger(),
    });
    const ready = await container.app.request('/readyz');
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      status: 'ready',
      checks: [{ name: 'database', status: 'ok' }],
    });

    expect(
      await container.unitOfWork.run(() => Promise.resolve(container.unitOfWork.isActive())),
    ).toBe(true);

    await container.close();
    const closed = await container.app.request('/readyz');
    expect(closed.status).toBe(503);
    expect(await closed.json()).toEqual({
      status: 'not_ready',
      checks: [{ name: 'database', status: 'failing' }],
    });
  });

  it('enqueues jobs from the API and runs them in the worker', async () => {
    const config = testConfig({ DATABASE_URL: testDatabase.url });
    const api = createContainer(config, { logger: new MemoryLogger() });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    try {
      const keys = new PostgresIdempotencyStore(testDatabase.database.db);
      const past = new Date(Date.now() - 60_000);
      await keys.claim({
        scope: 'user:u1',
        key: randomUUID(),
        claimId: randomUUID(),
        fingerprint: 'f',
        now: past,
        lockedUntil: past,
        expiresAt: past,
      });
      const remaining = async () => {
        const result = await testDatabase.database.db.execute<{ count: number }>(
          'select count(*)::int as count from idempotency_keys',
        );
        return result.rows[0]?.count;
      };

      await api.start();
      const id = (await api.jobs.enqueue('maintenance.purge-expired', {})) ?? '';
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await remaining()).toBe(1);

      await worker.start();
      await expect.poll(remaining, { timeout: 10_000 }).toBe(0);
      const queue = worker.jobs;
      if (!(queue instanceof PgBossJobQueue)) throw new Error('expected the pg-boss job queue');
      await expect.poll(() => queue.state('maintenance.purge-expired', id)).toBe('completed');
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });
});
