import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import { UnrecoverableJobError } from '../ports/jobs.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { defineJob, registerJobs } from './definition.js';
import type { JobServices } from './services.js';

const MESSAGE_ID = randomUUID();
const services = {} as JobServices;
const context = {
  id: 'job-1',
  name: 'email.send',
  attempt: 1,
  signal: new AbortController().signal,
};

function emailJob(run = vi.fn(() => Promise.resolve())) {
  const job = defineJob({
    name: 'email.send',
    attempts: 2,
    retryDelaySeconds: 5,
    timeoutSeconds: 30,
    payload: z.object({ messageId: z.uuid(), copies: z.number().int().min(1) }),
    run,
  });
  return { job, run };
}

describe('defineJob', () => {
  it('keeps the queue settings and hands run the checked payload, the job and the services', async () => {
    const { job, run } = emailJob();
    expect(job).toMatchObject({
      name: 'email.send',
      attempts: 2,
      retryDelaySeconds: 5,
      timeoutSeconds: 30,
    });
    expect(job).not.toHaveProperty('cron');

    const payload = { messageId: MESSAGE_ID, copies: 1, extra: true };
    await job.handle(payload, context, services);
    expect(run).toHaveBeenCalledWith(
      { messageId: payload.messageId, copies: 1 },
      context,
      services,
    );
  });

  it('fails a malformed payload for good, naming fields but never their values', async () => {
    const { job, run } = emailJob();
    const attempt = job.handle({ messageId: 'leaked-value-42', copies: 0 }, context, services);
    await expect(attempt).rejects.toBeInstanceOf(UnrecoverableJobError);
    await expect(attempt).rejects.toThrow(
      /^Job email\.send has a malformed payload: messageId: .+; copies: .+/,
    );
    await expect(attempt).rejects.not.toThrow(/leaked-value-42/);
    await expect(job.handle('not an object', context, services)).rejects.toThrow(/\(payload\): /);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('registerJobs', () => {
  it('runs each job through the queue and schedules those with a cron expression', async () => {
    const { job: email, run } = emailJob();
    const digest = defineJob({
      name: 'digest.daily',
      attempts: 1,
      retryDelaySeconds: 1,
      timeoutSeconds: 60,
      cron: '0 7 * * *',
      payload: z.object({}),
      run: () => Promise.resolve(),
    });
    const queue = new MemoryJobQueue({
      clock: new FixedClock(),
      ids: new SequentialIds(),
      logger: new MemoryLogger(),
      queues: [email, digest],
    });

    await registerJobs(queue, [email, digest], services);
    expect(queue.schedules).toEqual(
      new Map([['digest.daily', { cron: '0 7 * * *', payload: {} }]]),
    );

    await queue.enqueue('email.send', { messageId: MESSAGE_ID, copies: 2 });
    await queue.enqueue('email.send', { copies: 2 });
    expect(await queue.drain()).toEqual({ completed: 1, retried: 0, failed: 1 });
    expect(run).toHaveBeenCalledOnce();
  });
});
