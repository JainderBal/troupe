import { randomUUID } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Container, createContainer } from '../src/container.js';
import { FIRST_VERSION } from '../src/domain/versioning.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { testConfig } from '../src/testing/config.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
import { useTestDatabase } from '../src/testing/postgres.js';
import { PostgresSampleRepository } from './persistence/sample.js';

const testDatabase = useTestDatabase();
const NOW = '2026-02-01T10:00:00.000Z';

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/**
 * Two app instances, each with its own container and connection pool, sharing one database: the
 * production shape behind a load balancer. Each serves a create route backed by a real Postgres
 * repository.
 */
describe('request safety across instances', () => {
  const containers: Container[] = [];
  const control = { entered: 0, hold: null as Promise<void> | null };

  beforeEach(async () => {
    control.entered = 0;
    control.hold = null;
    await testDatabase.database.db.execute(
      'truncate idempotency_keys, rate_limit_counters, contract_samples',
    );
  });

  afterEach(async () => {
    await Promise.all(containers.splice(0).map((container) => container.close()));
  });

  function instance(env: Record<string, string> = {}): Container {
    const container = createContainer(
      testConfig({ DATABASE_URL: testDatabase.url, TRUST_PROXY: 'true', ...env }),
      { clock: new FixedClock(NOW), logger: silentLogger },
    );
    containers.push(container);

    const uow = new PostgresUnitOfWork(testDatabase.database.db, silentLogger);
    const samples = new PostgresSampleRepository(uow);
    const SampleSchema = z.object({ id: z.string(), name: z.string() });
    container.app.openapi(
      createRoute({
        method: 'post',
        path: '/api/test/samples',
        request: {
          body: {
            required: true,
            content: { 'application/json': { schema: z.object({ name: z.string().min(1) }) } },
          },
        },
        responses: {
          201: {
            description: 'Created.',
            content: { 'application/json': { schema: SampleSchema } },
          },
        },
      }),
      async (c) => {
        control.entered += 1;
        if (control.hold) await control.hold;
        const sample = {
          id: randomUUID(),
          name: c.req.valid('json').name,
          counter: 0,
          version: FIRST_VERSION,
          createdAt: new Date(NOW),
        };
        await uow.run(() => samples.insert(sample));
        return c.json({ id: sample.id, name: sample.name }, 201);
      },
    );
    return container;
  }

  const create = (container: Container, key: string, name = 'Launch plan') =>
    Promise.resolve(
      container.app.request('/api/test/samples', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
          'X-Forwarded-For': '203.0.113.20',
        },
        body: JSON.stringify({ name }),
      }),
    );

  async function storedSamples(): Promise<number> {
    const result = await testDatabase.database.db.execute<{ count: number }>(
      'select count(*)::int as count from contract_samples',
    );
    return result.rows[0]?.count ?? -1;
  }

  it('holds a rate limit across instances', async () => {
    const [a, b] = [
      instance({ RATE_LIMIT_PER_MINUTE: '3' }),
      instance({ RATE_LIMIT_PER_MINUTE: '3' }),
    ];
    const call = (container: Container, address: string) =>
      Promise.resolve(
        container.app.request('/api/v1/meta', { headers: { 'X-Forwarded-For': address } }),
      );

    const statuses: number[] = [];
    for (const container of [a, b, a, b]) {
      statuses.push((await call(container, '203.0.113.7')).status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect((await call(a, '203.0.113.8')).status).toBe(200);
  });

  it('replays a create on the other instance instead of running it again', async () => {
    const [a, b] = [instance(), instance()];
    const key = randomUUID();

    const first = await create(a, key);
    expect(first.status).toBe(201);
    const retry = await create(b, key);
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(await retry.json()).toEqual(await first.json());

    const reused = await create(b, key, 'A different plan');
    expect(reused.status).toBe(422);
    expect(await storedSamples()).toBe(1);
  });

  it('runs one of many concurrent duplicates sent to both instances', async () => {
    const [a, b] = [instance(), instance()];
    const key = randomUUID();
    const release = gate();
    control.hold = release.opened;

    let settled = 0;
    const attempts = Array.from({ length: 6 }, (_, index) =>
      create(index % 2 === 0 ? a : b, key).finally(() => {
        settled += 1;
      }),
    );
    // One request runs and waits at the gate; the five duplicates are refused meanwhile.
    await expect.poll(() => settled, { timeout: 10_000 }).toBe(5);
    expect(control.entered).toBe(1);
    release.open();

    const statuses = (await Promise.all(attempts)).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
    expect(await storedSamples()).toBe(1);

    const later = await create(b, key);
    expect(later.headers.get('idempotent-replayed')).toBe('true');
  });

  it('lets a retry run again after a failed attempt on the other instance', async () => {
    const [a, b] = [instance(), instance()];
    const key = randomUUID();
    const refused = await create(a, key, '');
    expect(refused.status).toBe(400);
    const retried = await create(b, key, 'Launch plan');
    expect(retried.status).toBe(201);
    expect(retried.headers.get('idempotent-replayed')).toBeNull();
    expect(await storedSamples()).toBe(1);
  });
});
