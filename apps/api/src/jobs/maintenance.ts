import { z } from 'zod';
import { defineJob } from './definition.js';

/** Every 10 minutes: deletes expired idempotency keys and ended rate-limit windows. */
export const purgeExpiredJob = defineJob({
  name: 'maintenance.purge-expired',
  attempts: 3,
  retryDelaySeconds: 30,
  timeoutSeconds: 120,
  cron: '*/10 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { maintenance }) => {
    await maintenance.purgeExpired();
  },
});
