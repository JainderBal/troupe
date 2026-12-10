import { z } from 'zod';
import { defineJob } from './definition.js';

/**
 * Every hour, at 17 past: the 90-day rule (#99, `CancelRequestService.sweepShipBy`). It warns the
 * members of each funded project 30 and 7 days before it has to ship, and cancels the projects
 * that didn't, refunding their backers. Hourly, so that each project's day starts in its own time
 * zone; it acts once a day at most, and a run that fails is simply replaced by the next one.
 */
export const sweepShipByJob = defineJob({
  name: 'project.ship-by-sweep',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  cron: '17 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { cancelRequests }) => {
    await cancelRequests.sweepShipBy();
  },
});
