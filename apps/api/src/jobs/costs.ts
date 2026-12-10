import { z } from 'zod';
import { REFUND_CONTRIBUTION_QUEUE, RELEASE_COST_QUEUE } from '../services/contributions.js';
import type { EventConsumer } from './consumers.js';
import { defineJob } from './definition.js';

/**
 * Sends a funded cost's money to its buyer (`CostReleaseService.release`), as soon as the last
 * share is paid, when the buyer's payout account can receive money, and hourly from the sweep. It
 * holds the money for a buyer who can't receive it yet, and cancels the cost once the hold runs
 * out. It fails while Stripe hasn't settled a payment, or a transfer fails, so it looks again a
 * minute later, then two, doubling for ten attempts in all, about eight and a half hours.
 */
export const releaseCostJob = defineJob({
  name: RELEASE_COST_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  payload: z.object({ projectId: z.uuid(), costId: z.uuid() }),
  run: async ({ projectId, costId }, _job, { costReleases }) => {
    await costReleases.release(projectId, costId);
  },
});

/**
 * Gives back a paid share of a cost that ended before its money was released, less Stripe's fee
 * (`CostReleaseService.refund`). It fails while Stripe hasn't settled the payment or its refund,
 * so it looks again a minute later, then two, doubling for ten attempts in all.
 */
export const refundContributionJob = defineJob({
  name: REFUND_CONTRIBUTION_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  payload: z.object({ contributionId: z.uuid() }),
  run: async ({ contributionId }, _job, { costReleases }) => {
    await costReleases.refund(contributionId);
  },
});

/**
 * Every hour, at 53 past: cancels each cost whose deadline passed before everyone paid, tells a
 * project of a receipt overdue, and starts again the releases and refunds whose jobs gave up
 * (`CostReleaseService.sweep`). A run that fails is simply replaced by the next one.
 */
export const sweepCostsJob = defineJob({
  name: 'cost.sweep',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  cron: '53 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { costReleases }) => {
    await costReleases.sweep();
  },
});

const PayoutAccountUpdated = z.looseObject({ status: z.string() });

/**
 * Sends the money held for a buyer once their payout account can receive it (#44): each change
 * to an account that leaves it enabled starts the release of every funded cost its person buys.
 */
export const costReleasesConsumer: EventConsumer = {
  name: 'cost-releases',
  types: ['payout_account.updated'],
  handle: async (event, services) => {
    const { status } = PayoutAccountUpdated.parse(event.payload);
    if (status !== 'enabled') return;
    await services.costReleases.queueReleases(event.actorId, event.id);
  },
};
