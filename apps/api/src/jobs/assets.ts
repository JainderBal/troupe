import { z } from 'zod';
import { defineJob } from './definition.js';

/**
 * Every 15 minutes: removes uploads nobody completed in time, and deletes the stored objects of
 * files that are gone (`AssetService.cleanUp`).
 */
export const cleanUpAssetsJob = defineJob({
  name: 'assets.clean-up',
  attempts: 3,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  cron: '*/15 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { assets }) => {
    await assets.cleanUp();
  },
});
