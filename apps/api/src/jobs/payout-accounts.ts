import { z } from 'zod';
import type { EventConsumer } from './consumers.js';

const TermsAcceptedPayload = z.object({ proposalId: z.uuid() });

/**
 * Reminds the members new terms pay whose payout account isn't ready (#37), once the terms take
 * effect: a payout can't pay them until it is.
 */
export const payoutAccountsConsumer: EventConsumer = {
  name: 'payout-accounts',
  types: ['terms.accepted'],
  handle: async (event, services) => {
    if (event.projectId === null) return;
    const { proposalId } = TermsAcceptedPayload.parse(event.payload);
    await services.payoutAccounts.remindPayees(event.projectId, proposalId);
  },
};
