import { z } from 'zod';
import { defineJob } from './definition.js';

/** Every 15 minutes: closes open invitations past their expiry (`InvitationService.expireDue`). */
export const expireInvitationsJob = defineJob({
  name: 'invitations.expire',
  attempts: 3,
  retryDelaySeconds: 30,
  timeoutSeconds: 120,
  cron: '*/15 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { invitations }) => {
    await invitations.expireDue();
  },
});
