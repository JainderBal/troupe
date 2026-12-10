import { z } from 'zod';
import { REVERSE_TRANSFER_QUEUE, SEND_PAYOUT_QUEUE } from '../services/payouts.js';
import type { EventConsumer } from './consumers.js';
import { defineJob } from './definition.js';

/**
 * Sends an approved payout's transfers (`PayoutService.send`), as soon as everyone approved it,
 * when a member's payout account can receive what was held for them, and hourly from the sweep. A
 * transfer Stripe refuses stays `failed`, and the job runs again a minute later, then two,
 * doubling for ten attempts in all, about eight and a half hours.
 */
export const sendPayoutJob = defineJob({
  name: SEND_PAYOUT_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  payload: z.object({ projectId: z.uuid(), payoutId: z.uuid() }),
  run: async ({ projectId, payoutId }, _job, { payouts }) => {
    await payouts.send(projectId, payoutId);
  },
});

/**
 * Takes a member's part of a refund back from their transfer (`PayoutService.reverse`). It waits
 * while the transfer is being sent, so it looks again a minute later, then two, doubling.
 */
export const reverseTransferJob = defineJob({
  name: REVERSE_TRANSFER_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  payload: z.object({ reversalId: z.uuid() }),
  run: async ({ reversalId }, _job, { payouts }) => {
    await payouts.reverse(reversalId);
  },
});

/**
 * Every hour, at 47 past: starts again the sending of every approved payout with money still to
 * send and every reversal still to take, and reminds members whose transfers have waited two weeks
 * for their payout account (`PayoutService.sweep`). A run that fails is simply replaced by the
 * next one.
 */
export const sweepPayoutsJob = defineJob({
  name: 'payout.sweep',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  cron: '47 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { payouts }) => {
    await payouts.sweep();
  },
});

const IncomeChanged = z.looseObject({ incomeId: z.uuid() });
const PayoutAccountUpdated = z.looseObject({ status: z.string() });

/**
 * What payouts hear of (#40): a project completed proposes its first payout in each currency it
 * holds money in; a payment, a refund or a dispute of its income gives back what payouts paid out
 * of it that it no longer holds, and restates a payout still open; and a payout account that can
 * receive money now starts sending what was held for its person.
 */
export const payoutsConsumer: EventConsumer = {
  name: 'payouts',
  types: ['project.completed', 'income.recorded', 'income.updated', 'payout_account.updated'],
  handle: async (event, services) => {
    switch (event.type) {
      case 'project.completed':
        if (event.projectId !== null) await services.payouts.proposeOnCompletion(event.projectId);
        return;
      case 'income.recorded':
      case 'income.updated': {
        if (event.projectId === null) return;
        const { incomeId } = IncomeChanged.parse(event.payload);
        await services.payouts.incomeChanged(event.projectId, incomeId);
        return;
      }
      case 'payout_account.updated': {
        const { status } = PayoutAccountUpdated.parse(event.payload);
        if (status !== 'enabled') return;
        await services.payouts.releaseHeld(event.actorId, event.id);
        return;
      }
      default:
        return;
    }
  },
};
