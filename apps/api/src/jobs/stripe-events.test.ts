import { describe, expect, it } from 'vitest';
import { FixedClock } from '../testing/fixed-clock.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { createMemoryStripeEvents } from '../testing/stripe.js';
import { registerJobs } from './definition.js';
import { queueSpecs } from './index.js';
import { dispatchStripeEventJob, STRIPE_EVENT_ATTEMPTS } from './stripe-events.js';

describe('dispatchStripeEventJob', () => {
  it('retries for about four hours before it gives up', () => {
    const [spec] = queueSpecs([dispatchStripeEventJob]);
    expect(spec).toMatchObject({ name: 'stripe.event', attempts: STRIPE_EVENT_ATTEMPTS });
    // The pause before each retry doubles: 30 s, 60 s, 120 s…
    const pauses = Array.from(
      { length: STRIPE_EVENT_ATTEMPTS - 1 },
      (_, retry) => (spec?.retryDelaySeconds ?? 0) * 2 ** retry,
    );
    const hours = pauses.reduce((sum, pause) => sum + pause, 0) / 3_600;
    expect(hours).toBeGreaterThan(4);
    expect(hours).toBeLessThan(4.5);
  });

  it('fails a malformed payload at once, without retrying', async () => {
    const clock = new FixedClock('2026-12-09T10:00:00.000Z');
    const stripe = createMemoryStripeEvents({
      clock,
      ids: new SequentialIds(),
      logger: new MemoryLogger(),
    });
    await registerJobs(
      stripe.jobs,
      [dispatchStripeEventJob],
      stubJobServices({ stripeEvents: stripe.service }),
    );

    await stripe.jobs.enqueue('stripe.event', { eventId: 'cs_test_1' });

    expect(await stripe.jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(stripe.jobs.jobs[0]?.lastError).toContain('Job stripe.event has a malformed payload');
  });
});
