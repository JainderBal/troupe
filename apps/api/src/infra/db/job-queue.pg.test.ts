import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type JobContext, type QueueSpec, UnrecoverableJobError } from '../../ports/jobs.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { useTestDatabase } from '../../testing/postgres.js';
import { PgBossJobQueue, type PgBossJobQueueOptions, uuidFromKey } from './job-queue.js';
import { PostgresUnitOfWork } from './unit-of-work.js';

const testDatabase = useTestDatabase();

function spec(name: string, attempts = 1): QueueSpec {
  return { name, attempts, retryDelaySeconds: 1, timeoutSeconds: 30 };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('PgBossJobQueue', () => {
  const started: PgBossJobQueue[] = [];

  afterEach(async () => {
    await Promise.all(started.splice(0).map((queue) => queue.stop()));
  });

  async function startQueue(
    queues: readonly QueueSpec[],
    options: Partial<PgBossJobQueueOptions> = {},
  ) {
    const logger = new MemoryLogger();
    const queue = new PgBossJobQueue({
      url: testDatabase.url,
      logger,
      queues,
      role: 'worker',
      pollingIntervalSeconds: 0.5,
      stopTimeoutMs: 5_000,
      ...options,
    });
    started.push(queue);
    await queue.start();
    return { queue, logger };
  }

  it('creates each queue with its attempts, backoff and timeout, and updates them later', async () => {
    const first = await startQueue([
      { name: 'test.settings', attempts: 4, retryDelaySeconds: 15, timeoutSeconds: 90 },
    ]);
    await first.queue.start();
    const settings = () =>
      testDatabase.database.db.execute<Record<string, unknown>>(
        `select retry_limit, retry_delay, retry_backoff, expire_seconds from pgboss.queue where name = 'test.settings'`,
      );
    expect((await settings()).rows).toEqual([
      { retry_limit: 3, retry_delay: 15, retry_backoff: true, expire_seconds: 90 },
    ]);

    await startQueue([
      { name: 'test.settings', attempts: 2, retryDelaySeconds: 5, timeoutSeconds: 60 },
    ]);
    expect((await settings()).rows).toEqual([
      { retry_limit: 1, retry_delay: 5, retry_backoff: true, expire_seconds: 60 },
    ]);
  });

  it('runs a job enqueued by an API instance on a worker, with its payload', async () => {
    const queues = [spec('test.handoff')];
    const api = await startQueue(queues, { role: 'api' });
    const worker = await startQueue(queues);
    const seen: { payload: unknown; job: Omit<JobContext, 'signal'> }[] = [];
    await worker.queue.work('test.handoff', (payload, { id, name, attempt }) => {
      seen.push({ payload, job: { id, name, attempt } });
      return Promise.resolve();
    });

    const id = await api.queue.enqueue('test.handoff', { projectId: 'p1' });
    expect(id).toEqual(expect.any(String));
    await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(1);
    expect(seen[0]).toEqual({
      payload: { projectId: 'p1' },
      job: { id, name: 'test.handoff', attempt: 1 },
    });
    await expect.poll(() => worker.queue.state('test.handoff', id ?? '')).toBe('completed');
  });

  it('runs a job with the same key once', async () => {
    const { queue } = await startQueue([spec('test.dedupe')]);
    const first = await queue.enqueue('test.dedupe', {}, { key: 'brief:p1:2026-02-01' });
    expect(first).toBe(uuidFromKey('test.dedupe', 'brief:p1:2026-02-01'));
    expect(await queue.enqueue('test.dedupe', {}, { key: 'brief:p1:2026-02-01' })).toBeNull();

    let runs = 0;
    await queue.work('test.dedupe', () => {
      runs += 1;
      return Promise.resolve();
    });
    await expect
      .poll(() => queue.state('test.dedupe', first ?? ''), { timeout: 10_000 })
      .toBe('completed');
    expect(await queue.enqueue('test.dedupe', {}, { key: 'brief:p1:2026-02-01' })).toBeNull();
    expect(runs).toBe(1);
  });

  it('retries a failing job, then fails it once its attempts run out', async () => {
    const { queue, logger } = await startQueue([spec('test.retry', 2)]);
    const attempts: number[] = [];
    await queue.work('test.retry', (_payload, job) => {
      attempts.push(job.attempt);
      return Promise.reject(new Error('mail provider down'));
    });
    const id = (await queue.enqueue('test.retry', {})) ?? '';

    await expect.poll(() => queue.state('test.retry', id), { timeout: 15_000 }).toBe('failed');
    expect(attempts).toEqual([1, 2]);
    const failures = logger.entries.filter((entry) => entry.fields.jobId === id);
    expect(failures.map((entry) => [entry.level, entry.message])).toEqual([
      ['warn', 'job attempt failed; it will be retried'],
      ['error', 'job failed'],
    ]);
    expect(failures[1]?.fields).toMatchObject({
      job: 'test.retry',
      attempt: 2,
      err: 'mail provider down',
    });
  });

  it('claims a backlog in batches, one after another, not one job per poll (#113)', async () => {
    const { queue } = await startQueue([{ ...spec('test.backlog'), batchSize: 5 }], {
      pollingIntervalSeconds: 5,
    });
    for (let n = 0; n < 12; n += 1) await queue.enqueue('test.backlog', { n });
    const seen: number[] = [];
    await queue.work('test.backlog', (payload) => {
      seen.push((payload as { n: number }).n);
      return Promise.resolve();
    });

    // One job per 5-second poll would take a minute.
    await expect.poll(() => seen.length, { timeout: 3_000 }).toBe(12);
    expect(seen.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, n) => n));
  });

  it('retries only the job that failed in a batch (#113)', async () => {
    const { queue } = await startQueue([{ ...spec('test.batch-retry', 2), batchSize: 3 }]);
    const ids: string[] = [];
    for (const n of [1, 2, 3]) ids.push((await queue.enqueue('test.batch-retry', { n })) ?? '');
    const runs: string[] = [];
    await queue.work('test.batch-retry', (payload, job) => {
      const { n } = payload as { n: number };
      runs.push(`${n}@${job.attempt}`);
      return n === 2 && job.attempt === 1
        ? Promise.reject(new Error('mail provider down'))
        : Promise.resolve();
    });

    for (const id of ids) {
      await expect
        .poll(() => queue.state('test.batch-retry', id), { timeout: 10_000 })
        .toBe('completed');
    }
    expect(runs.toSorted()).toEqual(['1@1', '2@1', '2@2', '3@1']);
  });

  it('fails an unrecoverable job without retrying it', async () => {
    const { queue, logger } = await startQueue([spec('test.unrecoverable', 3)]);
    let runs = 0;
    await queue.work('test.unrecoverable', () => {
      runs += 1;
      return Promise.reject(new UnrecoverableJobError('the payload names no recipient'));
    });
    const id = (await queue.enqueue('test.unrecoverable', {})) ?? '';

    await expect
      .poll(() => queue.state('test.unrecoverable', id), { timeout: 10_000 })
      .toBe('failed');
    expect(runs).toBe(1);
    expect(logger.find('job failed')?.fields).toMatchObject({ attempt: 1 });
  });

  it('lists the jobs that failed for good, and runs one once more when asked (#59)', async () => {
    const { queue } = await startQueue([spec('test.failures'), spec('test.fine')]);
    let failing = true;
    const attempts: number[] = [];
    await queue.work('test.failures', (_payload, job) => {
      attempts.push(job.attempt);
      return failing ? Promise.reject(new Error('mail provider down')) : Promise.resolve();
    });
    await queue.work('test.fine', () => Promise.resolve());
    const id = (await queue.enqueue('test.failures', {})) ?? '';
    const fine = (await queue.enqueue('test.fine', {})) ?? '';
    const since = new Date(Date.now() - 60_000);
    await expect.poll(() => queue.state('test.failures', id), { timeout: 10_000 }).toBe('failed');
    await expect.poll(() => queue.state('test.fine', fine), { timeout: 10_000 }).toBe('completed');

    // Other tests' jobs fail in this database too: only this test's queues are looked at.
    const listed = await queue.failures(since, 50);
    expect(listed.byQueue).toContainEqual({ queue: 'test.failures', failed: 1 });
    expect(listed.byQueue.map((failed) => failed.queue)).not.toContain('test.fine');
    expect(listed.total).toBe(listed.byQueue.reduce((total, failed) => total + failed.failed, 0));
    expect(listed.latest.filter((job) => job.queue === 'test.failures')).toEqual([
      {
        id,
        queue: 'test.failures',
        failedAt: expect.any(Date) as Date,
        error: 'mail provider down',
      },
    ]);
    expect(await queue.failures(new Date(Date.now() + 60_000), 10)).toEqual({
      total: 0,
      byQueue: [],
      latest: [],
    });

    failing = false;
    expect(await queue.retry('not-an-id')).toBe(false);
    expect(await queue.retry(randomUUID())).toBe(false);
    expect(await queue.retry(fine)).toBe(false);
    expect(await queue.retry(id)).toBe(true);
    await expect
      .poll(() => queue.state('test.failures', id), { timeout: 10_000 })
      .toBe('completed');
    expect(attempts).toEqual([1, 2]);
    expect(await queue.retry(id)).toBe(false);
    const after = await queue.failures(since, 50);
    expect(after.byQueue.map((failed) => failed.queue)).not.toContain('test.failures');
  });

  it('records a non-Error rejection as the failure message', async () => {
    const { queue, logger } = await startQueue([spec('test.non-error')]);
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    await queue.work('test.non-error', () => Promise.reject('plain string'));
    const id = (await queue.enqueue('test.non-error', {})) ?? '';
    await expect.poll(() => queue.state('test.non-error', id), { timeout: 10_000 }).toBe('failed');
    expect(logger.find('job failed')?.fields.err).toBe('plain string');
  });

  it('holds a job until startAfter', async () => {
    const { queue } = await startQueue([spec('test.later')]);
    let ranAt = 0;
    await queue.work('test.later', () => {
      ranAt = Date.now();
      return Promise.resolve();
    });
    const startAfter = new Date(Date.now() + 2_000);
    const id = (await queue.enqueue('test.later', {}, { startAfter })) ?? '';
    await expect.poll(() => queue.state('test.later', id), { timeout: 10_000 }).toBe('completed');
    expect(ranAt).toBeGreaterThanOrEqual(startAfter.getTime());
  });

  it('stores a schedule in UTC, and replaces it when scheduled again', async () => {
    const { queue } = await startQueue([spec('test.scheduled')]);
    await queue.schedule('test.scheduled', '0 7 * * *');
    await queue.schedule('test.scheduled', '30 6 * * *', { digest: true });
    const rows = await testDatabase.database.db.execute<Record<string, unknown>>(
      `select cron, timezone, data from pgboss.schedule where name = 'test.scheduled'`,
    );
    expect(rows.rows).toEqual([{ cron: '30 6 * * *', timezone: 'UTC', data: { digest: true } }]);
  });

  it('waits for a running job when it stops', async () => {
    const { queue } = await startQueue([spec('test.graceful')]);
    const entered = gate();
    let finished = false;
    await queue.work('test.graceful', async () => {
      entered.open();
      await new Promise((resolve) => setTimeout(resolve, 500));
      finished = true;
    });
    const id = (await queue.enqueue('test.graceful', {})) ?? '';
    await entered.opened;

    await queue.stop();
    expect(finished).toBe(true);
    const reader = await startQueue([spec('test.graceful')], { role: 'api' });
    expect(await reader.queue.state('test.graceful', id)).toBe('completed');
  });

  it('refuses job names that have no queue, and knows no state for unknown ids', async () => {
    const { queue } = await startQueue([spec('test.known')]);
    await expect(queue.enqueue('test.unknown', {})).rejects.toThrow(
      'No queue is defined for job test.unknown.',
    );
    await expect(queue.schedule('test.unknown', '* * * * *')).rejects.toThrow(/test\.unknown/);
    await expect(queue.work('test.unknown', () => Promise.resolve())).rejects.toThrow(
      /test\.unknown/,
    );
    expect(await queue.state('test.known', uuidFromKey('test.known', 'never'))).toBeNull();
  });

  it('stops quietly when it never started, and after a start that failed', async () => {
    const unstarted = new PgBossJobQueue({
      url: testDatabase.url,
      logger: new MemoryLogger(),
      queues: [],
      role: 'api',
    });
    await unstarted.stop();

    const unreachable = new URL(testDatabase.url);
    unreachable.port = '1';
    const broken = new PgBossJobQueue({
      url: unreachable.toString(),
      logger: new MemoryLogger(),
      queues: [],
      role: 'api',
    });
    await expect(broken.start()).rejects.toThrow();
    await broken.stop();
    await broken.stop();
  });

  it('inserts a job enqueued inside a unit of work in the unit transaction', async () => {
    const uow = new PostgresUnitOfWork(testDatabase.database.db, new MemoryLogger());
    const { queue } = await startQueue([spec('test.transactional')], {
      role: 'api',
      transaction: () => uow.currentClient(),
    });

    await expect(
      uow.run(async () => {
        await queue.enqueue('test.transactional', {}, { key: 'rolled-back' });
        throw new Error('rule broken');
      }),
    ).rejects.toThrow('rule broken');
    expect(
      await queue.state('test.transactional', uuidFromKey('test.transactional', 'rolled-back')),
    ).toBeNull();

    const id = await uow.run(async () => {
      const enqueued = await queue.enqueue('test.transactional', {}, { key: 'committed' });
      // pg-boss's own connections cannot see the job before the unit commits.
      expect(await queue.state('test.transactional', enqueued ?? '')).toBeNull();
      expect(await queue.enqueue('test.transactional', {}, { key: 'committed' })).toBeNull();
      return enqueued;
    });
    expect(id).toBe(uuidFromKey('test.transactional', 'committed'));
    expect(await queue.state('test.transactional', id ?? '')).toBe('created');
  });
});
