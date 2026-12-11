import { z } from 'zod';
import { REFUND_SALES_QUEUE, SYNC_OFFER_QUEUE } from '../services/offers.js';
import { defineJob } from './definition.js';

/**
 * Makes an offer's product and price in Stripe, or brings them in line with it, once it goes on
 * sale or changes while on sale (`OfferService.sync`, #38). Stripe finds the product by Troupe's id
 * and the price by its key, so a retry never makes a second. A call that fails runs again a minute
 * later, then two, doubling for ten attempts in all; a buyer who comes first has them made at once.
 */
export const syncOfferJob = defineJob({
  name: SYNC_OFFER_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  payload: z.object({ offerId: z.uuid() }),
  run: async ({ offerId }, _job, { offers }) => {
    await offers.sync(offerId);
  },
});

/**
 * Gives back every sale of a cancelled project, less Stripe's fee (`OfferService.refundSales`,
 * #144). It waits for the ledger to record each payment's fee, trying again a minute later, then
 * two, doubling for ten attempts in all; a sale refunded already is never refunded twice.
 */
export const refundSalesJob = defineJob({
  name: REFUND_SALES_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  payload: z.object({ projectId: z.uuid() }),
  run: async ({ projectId }, _job, { offers }) => {
    await offers.refundSales(projectId);
  },
});
