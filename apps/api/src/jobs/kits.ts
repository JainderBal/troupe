import { z } from 'zod';
import { defineJob } from './definition.js';

/**
 * Every quarter of an hour: reminds the members of each project whose release day has come, from
 * 9:00 in its time zone, who haven't marked their part as posted (#52,
 * `KitService.sweepReleaseReminders`). Each is reminded once, so a run that fails is simply
 * replaced by the next one.
 */
export const remindReleaseJob = defineJob({
  name: 'release.remind',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  cron: '*/15 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { kits }) => {
    await kits.sweepReleaseReminders();
  },
});
