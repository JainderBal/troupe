import { z } from 'zod';
import {
  EXPIRE_CONTRIBUTION_CHECKOUT_QUEUE,
  FUND_COST_QUEUE,
  SETTLE_CONTRIBUTION_QUEUE,
} from '../services/contributions.js';
import { defineJob } from './definition.js';

/**
 * Asks for an approved cost's shares (`ContributionService.fund`), as soon as everyone approved
 * it. A cost it never reaches is asked for by the hourly sweep instead, ten minutes on.
 */
export const fundCostJob = defineJob({
  name: FUND_COST_QUEUE,
  attempts: 5,
  retryDelaySeconds: 30,
  timeoutSeconds: 60,
  payload: z.object({ projectId: z.uuid(), costId: z.uuid() }),
  run: async ({ projectId, costId }, _job, { contributions }) => {
    await contributions.fund(projectId, costId);
  },
});

/**
 * Records a share's payment in the ledger once Stripe settled it, and refunds a payment the share
 * didn't need, less Stripe's fee (`ContributionService.settle`). It fails while Stripe hasn't
 * settled the payment or its refund, so it looks again a minute later, then two, doubling for ten
 * attempts in all, about eight and a half hours.
 */
export const settleContributionJob = defineJob({
  name: SETTLE_CONTRIBUTION_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  payload: z.object({
    contributionId: z.uuid(),
    paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9_]+$/),
  }),
  run: async ({ contributionId, paymentIntentId }, _job, { contributions }) => {
    await contributions.settle(contributionId, paymentIntentId);
  },
});

/**
 * Expires the Checkout of a share its cost no longer asks for, so that it takes nothing more
 * (`ContributionService.expireCheckout`). One paid meanwhile is refunded.
 */
export const expireContributionCheckoutJob = defineJob({
  name: EXPIRE_CONTRIBUTION_CHECKOUT_QUEUE,
  attempts: 5,
  retryDelaySeconds: 60,
  timeoutSeconds: 60,
  payload: z.object({ contributionId: z.uuid() }),
  run: async ({ contributionId }, _job, { contributions }) => {
    await contributions.expireCheckout(contributionId);
  },
});

/**
 * Every hour, at 41 past: reminds each member of a share still unpaid, once a day in the project's
 * own time zone, until the cost's deadline; and asks for the shares of an approved cost whose job
 * never ran (`ContributionService.sweep`). A run that fails is simply replaced by the next one.
 */
export const sweepContributionsJob = defineJob({
  name: 'contribution.sweep',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  cron: '41 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { contributions }) => {
    await contributions.sweep();
  },
});
