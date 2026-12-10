import { z } from 'zod';
import { defineJob } from './definition.js';

/**
 * Every hour: reminds each settled-up source's receiver of last month while they haven't declared
 * it, from 9:00 on the first in the project's time zone (#100, `SettleUpService.sweepReminders`).
 * Each source's month is reminded once, so a run that fails is simply replaced by the next one.
 */
export const remindSettleUpsJob = defineJob({
  name: 'settle-up.remind',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  cron: '7 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { settleUps }) => {
    await settleUps.sweepReminders();
  },
});
