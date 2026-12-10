import { z } from 'zod';
import { CHARGE_PLEDGE_QUEUE, REFUND_PLEDGE_QUEUE } from '../services/collection.js';
import { defineJob } from './definition.js';

/**
 * Every five minutes: closes the campaigns whose deadline has come, settles those whose week to
 * pay is over, and starts again the job of each pledge whose charge or refund isn't finished
 * (`CollectionService.sweep`). A campaign that can't be closed yet waits for the next run, so a
 * run that fails is simply replaced by the next one.
 */
export const sweepCampaignsJob = defineJob({
  name: 'campaign.sweep',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  cron: '*/5 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { collection }) => {
    await collection.sweep();
  },
});

/**
 * Charges one pledge with its saved card (`CollectionService.charge`). Stripe being down only
 * delays it: it tries again a minute later, then two, doubling for five attempts in all, and the
 * sweep starts it again within the hour after that.
 */
export const chargePledgeJob = defineJob({
  name: CHARGE_PLEDGE_QUEUE,
  attempts: 5,
  retryDelaySeconds: 60,
  timeoutSeconds: 60,
  payload: z.object({ pledgeId: z.uuid() }),
  run: async ({ pledgeId }, _job, { collection }) => {
    await collection.charge(pledgeId);
  },
});

/**
 * Refunds one paid pledge, less Stripe's fee (`CollectionService.refund`). It waits for the
 * ledger to record the payment's fee, trying again a minute later, then two, doubling for five
 * attempts in all; the sweep starts it again within the hour after that.
 */
export const refundPledgeJob = defineJob({
  name: REFUND_PLEDGE_QUEUE,
  attempts: 5,
  retryDelaySeconds: 60,
  timeoutSeconds: 60,
  payload: z.object({ pledgeId: z.uuid() }),
  run: async ({ pledgeId }, _job, { collection }) => {
    await collection.refund(pledgeId);
  },
});
