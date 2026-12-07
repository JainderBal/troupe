import { z } from 'zod';
import { EmailRejected } from '../ports/email.js';
import { UnrecoverableJobError } from '../ports/jobs.js';
import { SEND_EMAIL_QUEUE } from '../services/email/email-service.js';
import { defineJob } from './definition.js';

/** Six attempts, 30 seconds apart and doubling: the last one runs about 16 minutes in. */
export const SEND_EMAIL_ATTEMPTS = 6;

/** Sends one queued email. A refusal by the provider fails the job at once; anything else retries. */
export const sendEmailJob = defineJob({
  name: SEND_EMAIL_QUEUE,
  attempts: SEND_EMAIL_ATTEMPTS,
  retryDelaySeconds: 30,
  timeoutSeconds: 60,
  payload: z.object({ emailId: z.uuid() }),
  run: async ({ emailId }, job, { email }) => {
    try {
      await email.deliver(emailId, { lastAttempt: job.attempt >= SEND_EMAIL_ATTEMPTS });
    } catch (error) {
      if (error instanceof EmailRejected) {
        throw new UnrecoverableJobError(error.message, { cause: error });
      }
      throw error;
    }
  },
});
