import { describe, expect, it } from 'vitest';
import { JOBS, queueSpecs } from './index.js';

describe('the job list', () => {
  it('has unique names that pg-boss accepts as queue names', () => {
    const names = JOBS.map((job) => job.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/);
  });

  it('gives every job at least one attempt, a timeout, and a valid five-field schedule', () => {
    for (const job of JOBS) {
      expect(job.attempts).toBeGreaterThanOrEqual(1);
      expect(job.retryDelaySeconds).toBeGreaterThanOrEqual(1);
      expect(job.timeoutSeconds).toBeGreaterThanOrEqual(1);
      if (job.cron !== undefined) expect(job.cron.split(' ')).toHaveLength(5);
    }
  });

  it('lists the queue of every job, and nothing else', () => {
    expect(queueSpecs(JOBS)).toEqual(
      JOBS.map(({ name, attempts, retryDelaySeconds, timeoutSeconds, batchSize }) => ({
        name,
        attempts,
        retryDelaySeconds,
        timeoutSeconds,
        batchSize: batchSize ?? 1,
      })),
    );
  });

  it('claims event deliveries in batches and every other job one at a time (#113)', () => {
    for (const { name, batchSize } of queueSpecs(JOBS)) {
      expect(batchSize, name).toBe(name.startsWith('events.') ? 10 : 1);
    }
  });
});
