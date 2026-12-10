import { describe, expect, it } from 'vitest';
import { InvalidState, NotFound } from '../domain/errors.js';
import { registerJobs } from '../jobs/definition.js';
import { dispatchStripeEventJob, STRIPE_EVENT_ATTEMPTS } from '../jobs/stripe-events.js';
import type { PaymentEndpoint, PaymentEvent, Payments } from '../ports/payments.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments, paymentEvent } from '../testing/payments.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import {
  createMemoryStripeEvents,
  stripeEventBody,
  stripeSigned,
  TEST_WEBHOOK_SECRETS,
} from '../testing/stripe.js';
import type { StripeEventHandler } from './stripe-events.js';

/** A handler that notes each event it is given, and fails while `failures` lasts. */
function handlerFor(name: string, types: readonly string[], failures: unknown[] = []) {
  const handled: string[] = [];
  const handler: StripeEventHandler = {
    name,
    types,
    handle: (event) => {
      handled.push(event.id);
      if (failures.length === 0) return Promise.resolve();
      // A thrown value need not be an Error.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(failures.shift());
    },
  };
  return { handler, handled };
}

interface SetupOptions {
  readonly handlers?: readonly StripeEventHandler[];
  readonly secrets?: Readonly<Record<PaymentEndpoint, string | null>>;
  readonly payments?: Payments | null;
}

async function setup(options: SetupOptions = {}) {
  const clock = new FixedClock('2026-12-09T10:00:00.000Z');
  const logger = new MemoryLogger();
  const stripe = createMemoryStripeEvents({ clock, ids: new SequentialIds(), logger, ...options });
  await registerJobs(
    stripe.jobs,
    [dispatchStripeEventJob],
    stubJobServices({ stripeEvents: stripe.service }),
  );
  /** A delivery of `event`, signed as Stripe signs it now, to the endpoint it belongs to. */
  const deliver = (
    event: PaymentEvent,
    {
      endpoint = event.account === null ? 'platform' : 'connect',
      secret = TEST_WEBHOOK_SECRETS[endpoint],
      body = stripeEventBody(event),
      signedAt = clock.now(),
    }: {
      endpoint?: PaymentEndpoint;
      secret?: string;
      body?: string;
      signedAt?: Date;
    } = {},
  ) => stripe.service.receive(endpoint, stripeSigned(body, { at: signedAt, secret }), body);
  const warnings = (message: string) =>
    logger.entries.filter((entry) => entry.level === 'warn' && entry.message === message);
  return { ...stripe, clock, logger, deliver, warnings };
}

describe('StripeEventService.receive', () => {
  it('stores a signed event once, pending, with the job that handles it', async () => {
    const { deliver, stripeEvents, jobs, clock, logger } = await setup();
    const event = paymentEvent();

    expect(await deliver(event)).toBe('stored');

    expect(await stripeEvents.get(event.id)).toEqual({
      id: event.id,
      endpoint: 'platform',
      type: 'checkout.session.completed',
      account: null,
      payload: event.payload,
      createdAt: event.createdAt,
      receivedAt: clock.now(),
      status: 'pending',
      attempts: 0,
      lastError: null,
      processedAt: null,
    });
    expect(jobs.jobs).toMatchObject([
      { name: 'stripe.event', payload: { eventId: event.id }, key: event.id, state: 'created' },
    ]);
    expect(logger.find('stripe webhook received')?.fields).toEqual({
      eventId: event.id,
      type: event.type,
      endpoint: 'platform',
      outcome: 'stored',
    });
  });

  it("stores a connected account's event from the Connect endpoint, with its account", async () => {
    const { deliver, stripeEvents } = await setup();
    const event = paymentEvent({ id: 'evt_test_2', type: 'account.updated', account: 'acct_1Ada' });

    expect(await deliver(event)).toBe('stored');

    expect(await stripeEvents.get(event.id)).toMatchObject({
      endpoint: 'connect',
      type: 'account.updated',
      account: 'acct_1Ada',
    });
  });

  it('stores a repeated delivery once, with one job, even after the event is handled', async () => {
    const { deliver, stripeEvents, jobs, clock } = await setup();
    const event = paymentEvent();
    await deliver(event);
    const first = await stripeEvents.get(event.id);

    clock.advance({ minutes: 5 });
    expect(await deliver(event)).toBe('duplicate');
    await jobs.drain();
    clock.advance({ hours: 1 });
    expect(await deliver(event)).toBe('duplicate');

    expect(jobs.jobs).toHaveLength(1);
    expect(await stripeEvents.get(event.id)).toMatchObject({
      receivedAt: first?.receivedAt,
      status: 'ignored',
      attempts: 1,
    });
  });

  it.each([
    ['no signature', { headers: new Headers() }],
    ["the Connect endpoint's secret", { secret: TEST_WEBHOOK_SECRETS.connect }],
    ['an unknown secret', { secret: `whsec_${'c'.repeat(32)}` }],
    ['a signature over 5 minutes old', { signedAt: new Date('2026-12-09T09:54:59.000Z') }],
  ])('refuses a delivery with %s, and stores nothing', async (_, variant) => {
    const { deliver, service, stripeEvents, jobs, warnings } = await setup();
    const event = paymentEvent();

    const outcome =
      'headers' in variant
        ? await service.receive('platform', variant.headers, stripeEventBody(event))
        : await deliver(event, variant);

    expect(outcome).toBe('refused');
    expect(await stripeEvents.get(event.id)).toBeNull();
    expect(jobs.jobs).toEqual([]);
    expect(warnings('stripe webhook refused').map(({ fields }) => fields)).toEqual([
      { provider: 'stripe', endpoint: 'platform', reason: 'signature' },
    ]);
  });

  it('refuses every delivery to an endpoint without a signing secret', async () => {
    const { deliver, stripeEvents, warnings } = await setup({
      secrets: { platform: TEST_WEBHOOK_SECRETS.platform, connect: null },
    });
    const event = paymentEvent({ account: 'acct_1Ada' });

    expect(await deliver(event, { secret: TEST_WEBHOOK_SECRETS.connect })).toBe('refused');

    expect(await stripeEvents.get(event.id)).toBeNull();
    expect(warnings('stripe webhook refused')[0]?.fields).toMatchObject({
      endpoint: 'connect',
      reason: 'unconfigured',
    });
  });

  it('refuses a signed delivery it cannot read, or one sent to the wrong endpoint', async () => {
    const { deliver, stripeEvents, jobs } = await setup();
    const event = paymentEvent();

    expect(await deliver(event, { body: 'not json' })).toBe('invalid');
    // A platform event, signed with the Connect endpoint's secret.
    expect(await deliver(event, { endpoint: 'connect' })).toBe('invalid');

    expect(await stripeEvents.get(event.id)).toBeNull();
    expect(jobs.jobs).toEqual([]);
  });

  it('refuses a live-mode event, logs it, and stores nothing', async () => {
    const { deliver, stripeEvents, jobs, warnings } = await setup();
    const event = paymentEvent({ livemode: true });

    expect(await deliver(event)).toBe('livemode');

    expect(await stripeEvents.get(event.id)).toBeNull();
    expect(jobs.jobs).toEqual([]);
    expect(warnings('stripe webhook refused').map(({ fields }) => fields)).toEqual([
      { eventId: event.id, type: event.type, endpoint: 'platform', reason: 'livemode' },
    ]);
  });
});

describe('StripeEventService.dispatch', () => {
  it('marks an event that no handler takes ignored', async () => {
    const accounts = handlerFor('payout-accounts', ['account.updated']);
    const { deliver, stripeEvents, jobs, clock } = await setup({ handlers: [accounts.handler] });
    const event = paymentEvent();
    await deliver(event);

    expect(await jobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });

    expect(accounts.handled).toEqual([]);
    expect(await stripeEvents.get(event.id)).toMatchObject({
      status: 'ignored',
      attempts: 1,
      lastError: null,
      processedAt: clock.now(),
    });
  });

  it("runs every handler of the event's type, in order, and only those", async () => {
    const ledger = handlerFor('ledger', ['checkout.session.completed']);
    const accounts = handlerFor('payout-accounts', ['account.updated']);
    const pledges = handlerFor('pledges', ['setup_intent.succeeded', 'checkout.session.completed']);
    const { deliver, stripeEvents, jobs, clock, logger } = await setup({
      handlers: [ledger.handler, accounts.handler, pledges.handler],
    });
    const event = paymentEvent();
    await deliver(event);
    clock.advance({ seconds: 2 });

    await jobs.drain();

    expect([ledger.handled, accounts.handled, pledges.handled]).toEqual([
      [event.id],
      [],
      [event.id],
    ]);
    expect(await stripeEvents.get(event.id)).toMatchObject({
      status: 'processed',
      attempts: 1,
      processedAt: clock.now(),
    });
    expect(logger.find('stripe event processed')?.fields).toEqual({
      eventId: event.id,
      type: event.type,
      endpoint: 'platform',
      handlers: ['ledger', 'pledges'],
    });
  });

  it('retries a failing handler with doubling backoff, and keeps its last error', async () => {
    const ledger = handlerFor(
      'ledger',
      ['checkout.session.completed'],
      [new Error('The ledger was locked.'), 'Stripe timed out.'],
    );
    const { deliver, stripeEvents, jobs, clock } = await setup({ handlers: [ledger.handler] });
    const event = paymentEvent();
    await deliver(event);

    expect(await jobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect(await stripeEvents.get(event.id)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'ledger: The ledger was locked.',
    });

    clock.advance({ seconds: 29 });
    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });
    clock.advance({ seconds: 1 });
    expect(await jobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect((await stripeEvents.get(event.id))?.lastError).toBe('ledger: Stripe timed out.');

    clock.advance({ seconds: 59 });
    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });
    clock.advance({ seconds: 1 });
    expect(await jobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });

    expect(ledger.handled).toHaveLength(3);
    expect(await stripeEvents.get(event.id)).toMatchObject({
      status: 'processed',
      attempts: 3,
      lastError: 'ledger: Stripe timed out.',
      processedAt: clock.now(),
    });
  });

  it('fails the event once its last attempt fails, and leaves it to an operator', async () => {
    const failures = Array.from({ length: STRIPE_EVENT_ATTEMPTS }, (_, n) => new Error(`No. ${n}`));
    const ledger = handlerFor('ledger', ['checkout.session.completed'], failures);
    const { deliver, stripeEvents, jobs, clock, warnings } = await setup({
      handlers: [ledger.handler],
    });
    const event = paymentEvent();
    await deliver(event);

    for (let attempt = 1; attempt <= STRIPE_EVENT_ATTEMPTS; attempt += 1) {
      await jobs.drain();
      clock.advance({ hours: 3 });
    }

    expect(jobs.jobs).toMatchObject([{ state: 'failed', attempts: STRIPE_EVENT_ATTEMPTS }]);
    expect(await stripeEvents.get(event.id)).toMatchObject({
      status: 'failed',
      attempts: STRIPE_EVENT_ATTEMPTS,
      lastError: `ledger: No. ${STRIPE_EVENT_ATTEMPTS - 1}`,
      processedAt: null,
    });
    const handlerFailures = warnings('stripe event handler failed').map(({ fields }) => fields);
    expect(handlerFailures).toHaveLength(STRIPE_EVENT_ATTEMPTS);
    expect(handlerFailures.at(-2)).toMatchObject({ handler: 'ledger', final: false });
    expect(handlerFailures.at(-1)).toMatchObject({ handler: 'ledger', final: true });
  });

  it('cuts a long or multi-line error to one line of 1,000 characters', async () => {
    const ledger = handlerFor(
      'ledger',
      ['checkout.session.completed'],
      [new Error(`Line one\n  line two ${'x'.repeat(2_000)}`)],
    );
    const { deliver, stripeEvents, jobs } = await setup({ handlers: [ledger.handler] });
    await deliver(paymentEvent());

    await jobs.drain();

    const lastError = (await stripeEvents.get('evt_test_1'))?.lastError ?? '';
    expect(lastError).toHaveLength(1_000);
    expect(lastError.startsWith('ledger: Line one line two xxx')).toBe(true);
  });

  it('leaves an event alone once it is handled, failed or purged', async () => {
    const ledger = handlerFor('ledger', ['checkout.session.completed']);
    const { deliver, service, jobs, warnings } = await setup({ handlers: [ledger.handler] });
    await deliver(paymentEvent());
    await jobs.drain();

    await service.dispatch('evt_test_1', { lastAttempt: false });
    await service.dispatch('evt_test_9', { lastAttempt: false });

    expect(ledger.handled).toEqual(['evt_test_1']);
    expect(warnings('stripe event skipped: not stored').map(({ fields }) => fields)).toEqual([
      { eventId: 'evt_test_9' },
    ]);
  });

  it('runs outside any unit of work, so no handler holds a transaction while it waits', async () => {
    const { deliver, service, unitOfWork } = await setup();
    await deliver(paymentEvent());

    await expect(
      unitOfWork.run(() => service.dispatch('evt_test_1', { lastAttempt: false })),
    ).rejects.toThrow('StripeEventService.dispatch runs handlers, so it runs outside a unit.');
    await expect(unitOfWork.run(() => service.replay('evt_test_1'))).rejects.toThrow(
      'StripeEventService.replay runs handlers',
    );
  });
});

describe('StripeEventService.replay', () => {
  it("runs a handled event's handlers again", async () => {
    const ledger = handlerFor('ledger', ['checkout.session.completed']);
    const { deliver, service, jobs, clock } = await setup({ handlers: [ledger.handler] });
    await deliver(paymentEvent());
    await jobs.drain();
    clock.advance({ days: 2 });

    const replayed = await service.replay('evt_test_1');

    expect(ledger.handled).toEqual(['evt_test_1', 'evt_test_1']);
    expect(replayed).toMatchObject({
      id: 'evt_test_1',
      status: 'processed',
      attempts: 2,
      processedAt: clock.now(),
    });
  });

  it('fails the event when a replay fails, so its job leaves it alone, and rethrows', async () => {
    const ledger = handlerFor(
      'ledger',
      ['checkout.session.completed'],
      [new Error('The ledger was locked.')],
    );
    const { deliver, service, stripeEvents, jobs } = await setup({ handlers: [ledger.handler] });
    await deliver(paymentEvent());

    await expect(service.replay('evt_test_1')).rejects.toThrow('The ledger was locked.');
    expect(await stripeEvents.get('evt_test_1')).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'ledger: The ledger was locked.',
    });

    expect(await jobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
    expect(ledger.handled).toEqual(['evt_test_1']);
  });

  it("reads back from Stripe an event Troupe doesn't have, stores it and runs it", async () => {
    const payments = new FakePayments();
    const ledger = handlerFor('ledger', ['checkout.session.completed']);
    const { service, stripeEvents, jobs, clock } = await setup({
      handlers: [ledger.handler],
      payments,
    });
    const event = paymentEvent({ id: 'evt_test_7' });
    payments.events.set(event.id, event);

    expect(await service.replay(event.id)).toMatchObject({
      id: event.id,
      endpoint: 'platform',
      account: null,
      payload: event.payload,
      receivedAt: clock.now(),
      status: 'processed',
      attempts: 1,
    });
    expect(payments.retrieved).toEqual([{ eventId: event.id, account: null }]);
    expect(ledger.handled).toEqual([event.id]);
    expect(await stripeEvents.get(event.id)).not.toBeNull();
    // The replay ran it; no job was needed.
    expect(jobs.jobs).toEqual([]);
  });

  it("reads a connected account's event back from that account", async () => {
    const payments = new FakePayments();
    const { service } = await setup({ payments });
    const event = paymentEvent({ id: 'evt_test_8', type: 'account.updated', account: 'acct_1Ada' });
    payments.events.set(event.id, event);

    await expect(service.replay(event.id)).rejects.toThrow(NotFound);
    expect(await service.replay(event.id, 'acct_1Ada')).toMatchObject({
      endpoint: 'connect',
      account: 'acct_1Ada',
      status: 'ignored',
    });
  });

  it('says so when neither Troupe nor Stripe has the event', async () => {
    const { service } = await setup();

    await expect(service.replay('evt_test_9')).rejects.toMatchObject({
      constructor: NotFound,
      code: 'stripe_event_not_found',
      message: 'Neither Troupe nor Stripe has event evt_test_9 on the platform.',
    });
    await expect(service.replay('evt_test_9', 'acct_1Ada')).rejects.toThrow(
      'Neither Troupe nor Stripe has event evt_test_9 on acct_1Ada.',
    );
  });

  it('needs a Stripe key to read an event back', async () => {
    const { service } = await setup({ payments: null });

    await expect(service.replay('evt_test_9')).rejects.toMatchObject({
      constructor: InvalidState,
      code: 'stripe_off',
    });
  });

  it('refuses a live-mode event read back from Stripe, and stores nothing', async () => {
    const payments = new FakePayments();
    const { service, stripeEvents } = await setup({ payments });
    payments.events.set('evt_live_1', paymentEvent({ id: 'evt_live_1', livemode: true }));

    await expect(service.replay('evt_live_1')).rejects.toMatchObject({
      constructor: InvalidState,
      code: 'stripe_livemode',
    });
    expect(await stripeEvents.get('evt_live_1')).toBeNull();
  });
});
