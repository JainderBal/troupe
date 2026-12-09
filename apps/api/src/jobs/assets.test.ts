import { describe, expect, it, vi } from 'vitest';
import type { AssetService } from '../services/assets.js';
import { stubJobServices } from '../testing/jobs.js';
import { cleanUpAssetsJob } from './assets.js';

describe('cleanUpAssetsJob', () => {
  it('runs every 15 minutes and cleans up through the asset service', async () => {
    const cleanUp = vi.fn(() => Promise.resolve({ expired: 1, unused: 2, deleted: 3 }));
    const assets = { cleanUp } as unknown as AssetService;
    const context = {
      id: 'j1',
      name: cleanUpAssetsJob.name,
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    expect(cleanUpAssetsJob.name).toBe('assets.clean-up');
    expect(cleanUpAssetsJob.cron).toBe('*/15 * * * *');
    await cleanUpAssetsJob.handle({}, context, stubJobServices({ assets }));
    expect(cleanUp).toHaveBeenCalledOnce();
  });
});
