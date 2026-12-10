import { z } from 'zod';
import { SYNC_OFFER_QUEUE } from '../services/offers.js';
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
