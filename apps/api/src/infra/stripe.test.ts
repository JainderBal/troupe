import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { paymentEvent } from '../testing/payments.js';
import {
  stripeEventBody,
  stripeSigned,
  TEST_SECRET_KEY,
  TEST_WEBHOOK_SECRETS,
  testWebhookReceiver,
} from '../testing/stripe.js';
import {
  readStripeEvent,
  STRIPE_API_VERSION,
  STRIPE_SIGNATURE_HEADER,
  StripePayments,
} from './stripe.js';

const AT = new Date('2026-12-09T10:00:00.000Z');
const PLATFORM = TEST_WEBHOOK_SECRETS.platform;
const CONNECT = TEST_WEBHOOK_SECRETS.connect;
const ACCOUNT = 'acct_1Test';

const seconds = (n: number) => new Date(AT.getTime() + n * 1_000);

describe('StripeWebhookReceiver', () => {
  const receiver = testWebhookReceiver();
  const event = paymentEvent({ createdAt: AT });
  const body = stripeEventBody(event);

  it("reads an event signed with its endpoint's secret, keeping all of it", async () => {
    const receipt = await receiver.receive(
      'platform',
      stripeSigned(body, { at: AT, secret: PLATFORM }),
      body,
      seconds(1),
    );

    expect(receipt).toEqual({ ok: true, event });
  });

  it("reads a connected account's event at the Connect endpoint only", async () => {
    const onAccount = paymentEvent({ id: 'evt_test_2', account: ACCOUNT, createdAt: AT });
    const accountBody = stripeEventBody(onAccount);

    expect(
      await receiver.receive(
        'connect',
        stripeSigned(accountBody, { at: AT, secret: CONNECT }),
        accountBody,
        AT,
      ),
    ).toEqual({ ok: true, event: onAccount });
    // Signed for the wrong endpoint, each is refused for what it says.
    expect(
      await receiver.receive(
        'platform',
        stripeSigned(accountBody, { at: AT, secret: PLATFORM }),
        accountBody,
        AT,
      ),
    ).toEqual({ ok: false, reason: 'payload' });
    expect(
      await receiver.receive('connect', stripeSigned(body, { at: AT, secret: CONNECT }), body, AT),
    ).toEqual({ ok: false, reason: 'payload' });
  });

  it.each([
    ['no signature', () => new Headers()],
    ['an empty signature', () => new Headers({ [STRIPE_SIGNATURE_HEADER]: '' })],
    ['a signature that is not one', () => new Headers({ [STRIPE_SIGNATURE_HEADER]: 'v1=abc' })],
    ["another endpoint's secret", () => stripeSigned(body, { at: AT, secret: CONNECT })],
    [
      'a secret Stripe never gave',
      () => stripeSigned(body, { at: AT, secret: `whsec_${'c'.repeat(32)}` }),
    ],
  ])('refuses %s, and keeps only the reason', async (_case, headers) => {
    const receipt = await receiver.receive('platform', headers(), body, AT);

    expect(receipt).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a body changed after it was signed', async () => {
    const headers = stripeSigned(body, { at: AT, secret: PLATFORM });

    const receipt = await receiver.receive('platform', headers, body.replace('evt_', 'evt_x'), AT);

    expect(receipt).toEqual({ ok: false, reason: 'signature' });
  });

  it('takes a signature up to five minutes old when it arrives, and no older', async () => {
    const headers = stripeSigned(body, { at: AT, secret: PLATFORM });

    expect(await receiver.receive('platform', headers, body, seconds(300))).toMatchObject({
      ok: true,
    });
    expect(await receiver.receive('platform', headers, body, seconds(301))).toEqual({
      ok: false,
      reason: 'signature',
    });
  });

  it('refuses everything at an endpoint without a secret', async () => {
    const platformOnly = testWebhookReceiver({ platform: PLATFORM, connect: null });
    const accountBody = stripeEventBody(paymentEvent({ account: ACCOUNT }));

    expect(
      await platformOnly.receive(
        'connect',
        stripeSigned(accountBody, { at: AT, secret: CONNECT }),
        accountBody,
        AT,
      ),
    ).toEqual({ ok: false, reason: 'unconfigured' });
  });

  it.each([
    ['not JSON', 'not json'],
    ['JSON that is not an object', '[1, 2]'],
    [
      'an object that is not an event',
      JSON.stringify({ id: 'cs_test_1', object: 'checkout.session' }),
    ],
    [
      'an event without its data',
      JSON.stringify({ id: 'evt_1', object: 'event', type: 'a.b', livemode: false, created: 1 }),
    ],
    [
      'an event whose type is not one',
      stripeEventBody(paymentEvent({ type: 'Checkout Session Completed' })),
    ],
    [
      'a thin event notification',
      JSON.stringify({ id: 'evt_1', object: 'v2.core.event', type: 'v1.billing.meter' }),
    ],
  ])('refuses %s, signed or not', async (_case, unreadable) => {
    const receipt = await receiver.receive(
      'platform',
      stripeSigned(unreadable, { at: AT, secret: PLATFORM }),
      unreadable,
      AT,
    );

    expect(receipt).toEqual({ ok: false, reason: 'payload' });
  });
});

describe('readStripeEvent', () => {
  it('reads when Stripe created the event, from its seconds', () => {
    const event = readStripeEvent({
      id: 'evt_1',
      object: 'event',
      type: 'account.updated',
      account: ACCOUNT,
      livemode: true,
      created: 1_796_810_400,
      data: { object: { id: ACCOUNT, object: 'account' } },
      pending_webhooks: 1,
    });

    expect(event).toMatchObject({
      id: 'evt_1',
      type: 'account.updated',
      account: ACCOUNT,
      livemode: true,
      createdAt: new Date('2026-12-09T10:00:00.000Z'),
      payload: expect.objectContaining({ pending_webhooks: 1 }) as unknown,
    });
  });
});

interface Sent {
  readonly url: string;
  readonly headers: Headers;
}

/** Stripe's API, as a fetch that answers every call with `status` and `body`. */
function stripeAnswering(status: number, body: unknown) {
  const sent: Sent[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Request-Id': 'req_test' },
      }),
    );
  };
  const payments = new StripePayments({
    secretKey: TEST_SECRET_KEY,
    httpClient: Stripe.createFetchHttpClient(fetch),
  });
  return { payments, sent };
}

describe('StripePayments', () => {
  const event = paymentEvent({ createdAt: AT });

  it('reads an event back at the pinned API version, sending no telemetry', async () => {
    const { payments, sent } = stripeAnswering(200, event.payload);

    expect(await payments.retrieveEvent(event.id, null)).toEqual(event);
    // The SDK reports a call's timing with the next one, unless telemetry is off.
    await payments.retrieveEvent(event.id, null);

    expect(sent).toHaveLength(2);
    expect(sent[0]?.url).toBe(`https://api.stripe.com/v1/events/${event.id}`);
    expect(sent[0]?.headers.get('Stripe-Version')).toBe(STRIPE_API_VERSION);
    expect(sent[0]?.headers.get('Stripe-Account')).toBeNull();
    expect(sent[1]?.headers.get('X-Stripe-Client-Telemetry')).toBeNull();
  });

  it("reads a connected account's event on that account", async () => {
    const onAccount = paymentEvent({ account: ACCOUNT, createdAt: AT });
    const { payments, sent } = stripeAnswering(200, onAccount.payload);

    expect(await payments.retrieveEvent(onAccount.id, ACCOUNT)).toEqual(onAccount);
    expect(sent[0]?.headers.get('Stripe-Account')).toBe(ACCOUNT);
  });

  it('answers null for an event Stripe does not have', async () => {
    const { payments } = stripeAnswering(404, {
      error: {
        type: 'invalid_request_error',
        code: 'resource_missing',
        param: 'id',
        message: 'No such event',
      },
    });

    expect(await payments.retrieveEvent('evt_missing', null)).toBeNull();
  });

  it('throws on any other refusal, and on an answer it cannot read', async () => {
    const refused = stripeAnswering(401, {
      error: { type: 'invalid_request_error', message: 'Invalid API Key provided' },
    });
    await expect(refused.payments.retrieveEvent(event.id, null)).rejects.toBeInstanceOf(
      Stripe.errors.StripeAuthenticationError,
    );

    const unreadable = stripeAnswering(200, { id: event.id, object: 'event' });
    await expect(unreadable.payments.retrieveEvent(event.id, null)).rejects.toThrow(
      `Stripe answered with event ${event.id} in a shape Troupe cannot read.`,
    );
  });
});
