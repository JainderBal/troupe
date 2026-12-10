import { z } from 'zod';
import { STRIPE_EVENT_ID } from '../domain/stripe-events.js';
import { STRIPE_EVENT_QUEUE } from '../services/stripe-events.js';
import { defineJob } from './definition.js';

/**
 * Ten attempts, 30 seconds apart and doubling: the last runs about four hours in. Stripe stops
 * redelivering an event once Troupe has stored it, so the job does the retrying; after its last
 * attempt the event is failed until an operator replays it (`pnpm stripe:replay`).
 */
export const STRIPE_EVENT_ATTEMPTS = 10;

/** Runs the handlers of one stored Stripe event (#36). */
export const dispatchStripeEventJob = defineJob({
  name: STRIPE_EVENT_QUEUE,
  attempts: STRIPE_EVENT_ATTEMPTS,
  retryDelaySeconds: 30,
  // Handlers may call Stripe, which takes up to 20 seconds a call and retries twice.
  timeoutSeconds: 120,
  payload: z.object({ eventId: z.string().regex(STRIPE_EVENT_ID) }),
  run: ({ eventId }, job, { stripeEvents }) =>
    stripeEvents.dispatch(eventId, { lastAttempt: job.attempt >= STRIPE_EVENT_ATTEMPTS }),
});
