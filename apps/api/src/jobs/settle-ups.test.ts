import { describe, expect, it, vi } from 'vitest';
import type { SettleUpService } from '../services/settle-ups.js';
import { stubJobServices } from '../testing/jobs.js';
import { JOBS, queueSpecs } from './index.js';
import { remindSettleUpsJob } from './settle-ups.js';

describe('the settle-up reminder job (#100)', () => {
  it('reminds receivers hourly at 7 past, once a run: the next replaces one that failed', async () => {
    const sweepReminders = vi.fn(() => Promise.resolve(2));
    const settleUps = { sweepReminders } as unknown as SettleUpService;
    const context = {
      id: 'j1',
      name: remindSettleUpsJob.name,
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    expect(remindSettleUpsJob).toMatchObject({ name: 'settle-up.remind', cron: '7 * * * *' });
    expect(queueSpecs([remindSettleUpsJob])).toEqual([
      {
        name: 'settle-up.remind',
        attempts: 1,
        retryDelaySeconds: 60,
        timeoutSeconds: 120,
        batchSize: 1,
      },
    ]);
    expect(JOBS).toContain(remindSettleUpsJob);
    await remindSettleUpsJob.handle({}, context, stubJobServices({ settleUps }));
    expect(sweepReminders).toHaveBeenCalledOnce();
  });
});
