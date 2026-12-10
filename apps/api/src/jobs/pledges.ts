import { z } from 'zod';
import { PLEDGE_CARD_QUEUE } from '../services/pledges.js';
import { defineJob } from './definition.js';

/**
 * Takes a pledge's card off its customer in Stripe once it is no longer needed
 * (`PledgeService.releaseCard`), so that it can never be charged. Stripe being down only delays
 * it: it tries again a minute later, then two, doubling for five attempts in all.
 */
export const releasePledgeCardJob = defineJob({
  name: PLEDGE_CARD_QUEUE,
  attempts: 5,
  retryDelaySeconds: 60,
  timeoutSeconds: 60,
  payload: z.object({ pledgeId: z.uuid() }),
  run: async ({ pledgeId }, _job, { pledges }) => {
    await pledges.releaseCard(pledgeId);
  },
});
