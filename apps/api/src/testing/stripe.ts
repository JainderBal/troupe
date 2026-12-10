import Stripe from 'stripe';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import { STRIPE_SIGNATURE_HEADER, StripeWebhookReceiver } from '../infra/stripe.js';
import { queueSpecs } from '../jobs/index.js';
import { dispatchStripeEventJob } from '../jobs/stripe-events.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { PaymentEndpoint, PaymentEvent, Payments } from '../ports/payments.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryStripeEventRepository } from '../repositories/memory/stripe-events.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { type StripeEventHandler, StripeEventService } from '../services/stripe-events.js';
import { FakePayments } from './payments.js';

/** Signing secrets for tests, low in entropy so secret scanners pass them by. */
export const TEST_WEBHOOK_SECRETS: Readonly<Record<PaymentEndpoint, string>> = {
  platform: `whsec_${'a'.repeat(32)}`,
  connect: `whsec_${'b'.repeat(32)}`,
};

/** A test-mode secret key, for clients that never reach Stripe. */
export const TEST_SECRET_KEY = `sk_test_${'a'.repeat(24)}`;

/** Stripe's webhooks as production checks them, with the test secrets. */
export function testWebhookReceiver(
  secrets: Readonly<Record<PaymentEndpoint, string | null>> = TEST_WEBHOOK_SECRETS,
): StripeWebhookReceiver {
  return new StripeWebhookReceiver(secrets);
}

/** `event` as Stripe sends it: its JSON. */
export function stripeEventBody(event: PaymentEvent): string {
  return JSON.stringify(event.payload);
}

/** The headers of a delivery of `body`, signed as Stripe signs it, at `at`. */
export function stripeSigned(
  body: string,
  { at, secret }: { readonly at: Date; readonly secret: string },
): Headers {
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret,
    timestamp: Math.floor(at.getTime() / 1_000),
  });
  return new Headers({ [STRIPE_SIGNATURE_HEADER]: signature, 'Content-Type': 'application/json' });
}

export interface MemoryStripeEventsOptions {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Default: none, so every event is ignored. */
  readonly handlers?: readonly StripeEventHandler[];
  /** Default: the test secrets, on both endpoints. */
  readonly secrets?: Readonly<Record<PaymentEndpoint, string | null>>;
  /** Default: a `FakePayments`. Null, as without a Stripe key. */
  readonly payments?: Payments | null;
  /** Share another service's store and unit of work, as the container does. */
  readonly store?: MemoryStore;
  readonly unitOfWork?: MemoryUnitOfWork;
}

/**
 * Stripe's events (#36) on memory stores and a memory job queue that has the dispatcher's queue.
 * Tests that run the dispatcher register its job on `jobs`.
 */
export function createMemoryStripeEvents(options: MemoryStripeEventsOptions) {
  const { clock, ids, logger } = options;
  const store = options.store ?? new MemoryStore();
  const unitOfWork = options.unitOfWork ?? new MemoryUnitOfWork(store, logger);
  const stripeEvents = new MemoryStripeEventRepository(store, unitOfWork);
  const jobs = new MemoryJobQueue({
    clock,
    ids,
    logger,
    unitOfWork,
    queues: queueSpecs([dispatchStripeEventJob]),
  });
  const payments = options.payments === undefined ? new FakePayments() : options.payments;
  const service = new StripeEventService({
    unitOfWork,
    stripeEvents,
    webhooks: testWebhookReceiver(options.secrets),
    payments,
    jobs,
    handlers: options.handlers ?? [],
    clock,
    logger,
  });
  return { store, unitOfWork, stripeEvents, jobs, payments, service };
}

export type MemoryStripeEvents = ReturnType<typeof createMemoryStripeEvents>;
