import { describe, expect, it } from 'vitest';
import { type JobContext, type QueueSpec, UnrecoverableJobError } from '../ports/jobs.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { MemoryJobQueue } from './memory-job-queue.js';

const EMAIL: QueueSpec = {
  name: 'email.send',
  attempts: 3,
  retryDelaySeconds: 10,
  timeoutSeconds: 30,
};
const BRIEF: QueueSpec = {
  name: 'brief.daily',
  attempts: 1,
  retryDelaySeconds: 1,
  timeoutSeconds: 60,
};

function setup() {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const logger = new MemoryLogger();
  const unitOfWork = new MemoryUnitOfWork(new MemoryStore(), logger);
  const queue = new MemoryJobQueue({
    clock,
    ids: new SequentialIds(),
    logger,
    queues: [EMAIL, BRIEF],
    pollIntervalMs: 5,
    unitOfWork,
  });
  return { clock, logger, queue, unitOfWork };
}

describe('MemoryJobQueue', () => {
  it('runs due jobs in the order they were enqueued, with a copy of the payload', async () => {
    const { queue } = setup();
    const seen: { payload: unknown; job: Omit<JobContext, 'signal'> }[] = [];
    await queue.work('email.send', (payload, { id, name, attempt }) => {
      seen.push({ payload, job: { id, name, attempt } });
      return Promise.resolve();
    });
    const payload = { to: 'member-1' };
    const first = await queue.enqueue('email.send', payload);
    await queue.enqueue('email.send', { to: 'member-2' });

    expect(await queue.drain()).toEqual({ completed: 2, retried: 0, failed: 0 });
    expect(seen).toEqual([
      { payload: { to: 'member-1' }, job: { id: first, name: 'email.send', attempt: 1 } },
      { payload: { to: 'member-2' }, job: expect.objectContaining({ attempt: 1 }) as object },
    ]);
    expect(seen[0]?.payload).not.toBe(payload);
    expect(queue.jobs.map((job) => job.state)).toEqual(['completed', 'completed']);
    expect(await queue.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });
  });

  it('runs a job with the same key once', async () => {
    const { queue } = setup();
    let runs = 0;
    await queue.work('brief.daily', () => {
      runs += 1;
      return Promise.resolve();
    });
    const first = await queue.enqueue('brief.daily', {}, { key: 'brief:p1:2026-02-01' });
    expect(first).toEqual(expect.any(String));
    expect(await queue.enqueue('brief.daily', {}, { key: 'brief:p1:2026-02-01' })).toBeNull();
    await queue.drain();
    expect(await queue.enqueue('brief.daily', {}, { key: 'brief:p1:2026-02-01' })).toBeNull();
    expect(await queue.enqueue('brief.daily', {}, { key: 'brief:p1:2026-02-02' })).not.toBeNull();
    await queue.drain();
    expect(runs).toBe(2);
  });

  it('waits for startAfter, and leaves jobs without a handler alone', async () => {
    const { queue, clock } = setup();
    let runs = 0;
    await queue.work('email.send', () => {
      runs += 1;
      return Promise.resolve();
    });
    await queue.enqueue('email.send', {}, { startAfter: new Date('2026-02-01T11:00:00.000Z') });
    await queue.enqueue('brief.daily', {});
    await queue.drain();
    expect(runs).toBe(0);
    clock.set('2026-02-01T11:00:00.000Z');
    await queue.drain();
    expect(runs).toBe(1);
    expect(queue.jobs.map((job) => job.state)).toEqual(['completed', 'created']);
  });

  it('retries with exponential backoff, then fails after the last attempt', async () => {
    const { queue, clock, logger } = setup();
    await queue.work('email.send', () => Promise.reject(new Error('mail provider down')));
    const id = await queue.enqueue('email.send', { to: 'member-1' });

    expect(await queue.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect(queue.jobs[0]).toMatchObject({
      state: 'retry',
      attempts: 1,
      runAfter: new Date('2026-02-01T10:00:10.000Z'),
      lastError: 'mail provider down',
    });
    clock.advance({ seconds: 10 });
    expect(await queue.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect(queue.jobs[0]?.runAfter).toEqual(new Date('2026-02-01T10:00:30.000Z'));
    clock.advance({ seconds: 19 });
    expect(await queue.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });
    clock.advance({ seconds: 1 });
    expect(await queue.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(queue.jobs[0]).toMatchObject({ state: 'failed', attempts: 3 });

    const failures = logger.entries.filter((entry) => entry.fields.jobId === id);
    expect(failures.map((entry) => [entry.level, entry.fields.attempt])).toEqual([
      ['warn', 1],
      ['warn', 2],
      ['error', 3],
    ]);
    expect(failures[2]).toMatchObject({
      message: 'job failed',
      fields: { job: 'email.send', err: 'mail provider down' },
    });
  });

  it('fails an unrecoverable job at once', async () => {
    const { queue } = setup();
    await queue.work('email.send', () =>
      Promise.reject(new UnrecoverableJobError('the payload names no recipient')),
    );
    await queue.enqueue('email.send', {});
    expect(await queue.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(queue.jobs[0]).toMatchObject({ state: 'failed', attempts: 1 });
  });

  it('counts a thrown non-Error as a failure too', async () => {
    const { queue, logger } = setup();
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    await queue.work('brief.daily', () => Promise.reject('plain string'));
    await queue.enqueue('brief.daily', {});
    await queue.drain();
    expect(queue.jobs[0]).toMatchObject({ state: 'failed', lastError: 'plain string' });
    expect(logger.find('job failed')?.fields.err).toBe('plain string');
  });

  it('records schedules', async () => {
    const { queue } = setup();
    await queue.schedule('brief.daily', '0 7 * * *');
    await queue.schedule('email.send', '*/5 * * * *', { digest: true });
    expect(queue.schedules).toEqual(
      new Map([
        ['brief.daily', { cron: '0 7 * * *', payload: {} }],
        ['email.send', { cron: '*/5 * * * *', payload: { digest: true } }],
      ]),
    );
  });

  it('refuses names that have no queue', async () => {
    const { queue } = setup();
    await expect(queue.enqueue('nope', {})).rejects.toThrow('No queue is defined for job nope.');
    await expect(queue.work('nope', () => Promise.resolve())).rejects.toThrow(/nope/);
    await expect(queue.schedule('nope', '* * * * *')).rejects.toThrow(/nope/);
  });

  it('drains on a timer once started, until stopped', async () => {
    const { queue } = setup();
    let runs = 0;
    await queue.work('email.send', () => {
      runs += 1;
      return Promise.resolve();
    });
    await queue.start();
    await queue.start();
    await queue.enqueue('email.send', {});
    await expect.poll(() => runs).toBe(1);
    await queue.stop();
    await queue.enqueue('email.send', {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(runs).toBe(1);
  });

  it('shares one drain between concurrent callers', async () => {
    const { queue } = setup();
    await queue.work('email.send', () => Promise.resolve());
    await queue.enqueue('email.send', {});
    const [first, second] = await Promise.all([queue.drain(), queue.drain()]);
    expect(first).toEqual({ completed: 1, retried: 0, failed: 0 });
    expect(second).toBe(first);
  });

  it('adds a job enqueued inside a unit when the unit commits, and never if it rolls back', async () => {
    const { queue, unitOfWork } = setup();
    const committed = await unitOfWork.run(async () => {
      const id = await queue.enqueue('email.send', { to: 'member-1' }, { key: 'email-1' });
      expect(queue.jobs).toEqual([]);
      return id;
    });
    expect(queue.jobs.map((job) => [job.id, job.key])).toEqual([[committed, 'email-1']]);

    await expect(
      unitOfWork.run(async () => {
        await queue.enqueue('email.send', { to: 'member-2' }, { key: 'email-2' });
        throw new Error('rule broken');
      }),
    ).rejects.toThrow('rule broken');
    expect(queue.jobs.map((job) => job.key)).toEqual(['email-1']);

    // A key is checked against committed jobs at once, and again when the unit commits.
    await unitOfWork.run(async () => {
      expect(await queue.enqueue('email.send', {}, { key: 'email-1' })).toBeNull();
      expect(await queue.enqueue('email.send', {}, { key: 'email-3' })).not.toBeNull();
      expect(await queue.enqueue('email.send', {}, { key: 'email-3' })).not.toBeNull();
    });
    expect(queue.jobs.map((job) => job.key)).toEqual(['email-1', 'email-3']);
    await expect(unitOfWork.run(() => queue.enqueue('nope', {}))).rejects.toThrow(
      'No queue is defined for job nope.',
    );
  });

  it('lists the jobs that failed for good since a time, by queue, the latest first (#59)', async () => {
    const { queue, clock } = setup();
    await queue.work('email.send', () => Promise.reject(new Error('Resend is down')));
    await queue.work('brief.daily', () =>
      Promise.reject(new UnrecoverableJobError('No such project.')),
    );
    const brief = await queue.enqueue('brief.daily', {});
    const email = await queue.enqueue('email.send', {});
    const briefFailedAt = clock.now();
    await queue.drain();
    clock.advance({ seconds: 10 });
    await queue.drain();
    clock.advance({ seconds: 20 });
    await queue.drain();
    const emailFailedAt = clock.now();

    expect(await queue.failures(new Date(0), 10)).toEqual({
      total: 2,
      byQueue: [
        { queue: 'brief.daily', failed: 1 },
        { queue: 'email.send', failed: 1 },
      ],
      latest: [
        { id: email, queue: 'email.send', failedAt: emailFailedAt, error: 'Resend is down' },
        { id: brief, queue: 'brief.daily', failedAt: briefFailedAt, error: 'No such project.' },
      ],
    });
    expect((await queue.failures(emailFailedAt, 10)).total).toBe(1);
    expect((await queue.failures(new Date(0), 1)).latest.map((job) => job.id)).toEqual([email]);
  });

  it('gives a failed job one more attempt, due now, and nothing else (#59)', async () => {
    const { queue } = setup();
    let fail = true;
    await queue.work('brief.daily', () =>
      fail ? Promise.reject(new Error('Claude is down')) : Promise.resolve(),
    );
    const id = await queue.enqueue('brief.daily', {});
    if (id === null) throw new Error('expected a job');
    await queue.drain();

    expect(await queue.retry('00000000-0000-7000-8000-000000000999')).toBe(false);
    fail = false;
    expect(await queue.retry(id)).toBe(true);
    expect(await queue.retry(id)).toBe(false);
    expect(await queue.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
    expect((await queue.failures(new Date(0), 10)).total).toBe(0);
    expect(await queue.retry(id)).toBe(false);
  });
});
