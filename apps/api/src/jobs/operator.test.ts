import { describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import type { OperatorService } from '../services/operator.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { registerJobs } from './definition.js';
import { queueSpecs } from './index.js';
import { alertJob, moneyCheckJob, watchJob } from './operator.js';

const JOBS = [watchJob, alertJob, moneyCheckJob];

async function setup() {
  const calls: string[] = [];
  const operator = {
    watch: () => {
      calls.push('watch');
      return Promise.resolve([]);
    },
    sendAlert: (alert: string, detail: string) => {
      calls.push(`alert ${alert}: ${detail}`);
      return Promise.resolve();
    },
    moneyCheck: () => {
      calls.push('money check');
      return Promise.resolve();
    },
  } as unknown as OperatorService;
  const jobs = new MemoryJobQueue({
    clock: new FixedClock(),
    ids: new SequentialIds(),
    logger: new MemoryLogger(),
    queues: queueSpecs(JOBS),
  });
  await registerJobs(jobs, JOBS, stubJobServices({ operator }));
  return { calls, jobs };
}

describe('the ops jobs (#59)', () => {
  it('watch every five minutes, and check the money daily after the ledger is reconciled', () => {
    expect(watchJob.cron).toBe('*/5 * * * *');
    expect(moneyCheckJob.cron).toBe('7 5 * * *');
    expect(queueSpecs(JOBS)).toEqual([
      expect.objectContaining({ name: 'ops.watch', attempts: 1 }),
      expect.objectContaining({ name: 'ops.alert', attempts: 3 }),
      expect.objectContaining({ name: 'ops.money-check', attempts: 1 }),
    ]);
  });

  it('run the operator service', async () => {
    const { calls, jobs } = await setup();
    await jobs.enqueue('ops.watch', {});
    await jobs.enqueue('ops.alert', { alert: 'jobs_failed', detail: '1 job failed.' });
    await jobs.enqueue('ops.money-check', {});

    expect(await jobs.drain()).toEqual({ completed: 3, retried: 0, failed: 0 });
    expect(calls).toEqual(['watch', 'alert jobs_failed: 1 job failed.', 'money check']);
  });

  it('fail an alert that names no alert at once, emailing nothing', async () => {
    const { calls, jobs } = await setup();
    await jobs.enqueue('ops.alert', { alert: 'everything', detail: 'All of it.' });

    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(calls).toEqual([]);
  });
});
