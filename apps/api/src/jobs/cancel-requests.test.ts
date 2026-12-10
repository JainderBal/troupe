import { describe, expect, it, vi } from 'vitest';
import type { CancelRequestService } from '../services/cancel-requests.js';
import { stubJobServices } from '../testing/jobs.js';
import { sweepShipByJob } from './cancel-requests.js';
import { JOBS, queueSpecs } from './index.js';

describe('sweepShipByJob', () => {
  it('runs the 90-day rule (#99) hourly at 17 past, once a run: the next replaces one that failed', async () => {
    const sweepShipBy = vi.fn(() => Promise.resolve({ warned: 1, cancelled: 0, failed: 0 }));
    const cancelRequests = { sweepShipBy } as unknown as CancelRequestService;
    const context = {
      id: 'j1',
      name: sweepShipByJob.name,
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    expect(sweepShipByJob).toMatchObject({ name: 'project.ship-by-sweep', cron: '17 * * * *' });
    expect(queueSpecs([sweepShipByJob])).toEqual([
      expect.objectContaining({ attempts: 1, timeoutSeconds: 300 }),
    ]);
    expect(JOBS.map(({ name }) => name)).toContain('project.ship-by-sweep');
    await sweepShipByJob.handle({}, context, stubJobServices({ cancelRequests }));
    expect(sweepShipBy).toHaveBeenCalledOnce();
  });
});
