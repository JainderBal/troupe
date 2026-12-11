import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { ExternalService, Validation } from '../domain/errors.js';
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

  it("reports any other refusal as Stripe's failure, without Stripe's words", async () => {
    const refused = stripeAnswering(401, {
      error: {
        type: 'invalid_request_error',
        message: `Invalid API Key provided: sk_test_****${'a'.repeat(4)}`,
      },
    });
    const failure = await refused.payments.retrieveEvent(event.id, null).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(ExternalService);
    expect(failure).toMatchObject({
      code: 'stripe_failed',
      service: 'stripe',
      message: 'Stripe failed: StripeAuthenticationError, request req_test.',
    });
  });

  it('throws on an answer it cannot read', async () => {
    const unreadable = stripeAnswering(200, { id: event.id, object: 'event' });
    await expect(unreadable.payments.retrieveEvent(event.id, null)).rejects.toThrow(
      `Stripe answered with event ${event.id} in a shape Troupe cannot read.`,
    );
  });
});

/** Stripe's API, as a fetch that answers each call by its path; 404 for any other. */
function stripeRouting(routes: Readonly<Record<string, { status?: number; body: unknown }>>) {
  const sent: URL[] = [];
  const fetch = (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    sent.push(url);
    const answer = routes[url.pathname] ?? {
      status: 404,
      body: {
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: 'No such object',
        },
      },
    };
    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status ?? 200,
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

describe("StripePayments' reads for the ledger", () => {
  const created = AT.getTime() / 1_000;
  const balance = {
    id: 'txn_test_1',
    object: 'balance_transaction',
    amount: 2_500,
    fee: 103,
    net: 2_397,
    currency: 'usd',
    created,
  };
  const charge = {
    id: 'ch_test_1',
    object: 'charge',
    amount: 2_500,
    amount_refunded: 1_000,
    currency: 'usd',
    created,
    disputed: true,
    payment_intent: 'pi_test_1',
    billing_details: { email: 'backer@example.com', address: { country: 'CA' } },
    balance_transaction: balance,
  };
  const intent = {
    id: 'pi_test_1',
    object: 'payment_intent',
    status: 'succeeded',
    amount: 2_500,
    amount_received: 2_500,
    currency: 'usd',
    metadata: { troupe_project_id: '0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e21' },
    created,
    latest_charge: charge,
  };
  const list = (url: string, data: unknown[]) => ({
    body: { object: 'list', url, has_more: false, data },
  });
  const refunds = list('/v1/refunds', [
    {
      id: 're_test_1',
      object: 'refund',
      balance_transaction: { ...balance, id: 'txn_test_2', amount: -1_000, fee: 0, net: -1_000 },
      failure_balance_transaction: null,
    },
  ]);
  const disputes = list('/v1/disputes', [
    {
      id: 'du_test_1',
      object: 'dispute',
      status: 'needs_response',
      balance_transactions: [
        { ...balance, id: 'txn_test_3', amount: -2_500, fee: 1_500, net: -4_000 },
      ],
    },
  ]);
  const expand = (url: URL) =>
    [...url.searchParams].filter(([key]) => key.startsWith('expand')).map(([, value]) => value);

  it('reads a payment with its latest charge', async () => {
    const { payments, sent } = stripeRouting({ '/v1/payment_intents/pi_test_1': { body: intent } });

    expect(await payments.retrievePayment('pi_test_1')).toEqual({
      id: 'pi_test_1',
      status: 'succeeded',
      amountCents: 2_500,
      currency: 'usd',
      metadata: intent.metadata,
      createdAt: AT,
      charge: { id: 'ch_test_1', refundedCents: 1_000, disputed: true },
      failureCode: null,
    });
    expect(expand(sent[0]!)).toEqual(['latest_charge']);
  });

  it('answers null for a payment Stripe does not have, and reads one not charged yet', async () => {
    const { payments } = stripeRouting({
      '/v1/payment_intents/pi_test_2': {
        body: {
          ...intent,
          id: 'pi_test_2',
          status: 'requires_payment_method',
          latest_charge: null,
        },
      },
    });

    expect(await payments.retrievePayment('pi_missing')).toBeNull();
    expect(await payments.retrievePayment('pi_test_2')).toMatchObject({
      status: 'requires_payment_method',
      charge: null,
    });
  });

  it('refuses a latest charge Stripe left unexpanded', async () => {
    const { payments } = stripeRouting({
      '/v1/payment_intents/pi_test_1': { body: { ...intent, latest_charge: 'ch_test_1' } },
    });

    await expect(payments.retrievePayment('pi_test_1')).rejects.toThrow(
      'Stripe answered with the latest charge of pi_test_1 unexpanded.',
    );
  });

  it('reads a charge with everything that moved money for it', async () => {
    const { payments, sent } = stripeRouting({
      '/v1/charges/ch_test_1': { body: charge },
      '/v1/refunds': refunds,
      '/v1/disputes': disputes,
    });
    const move = (id: string, amountCents: number, feeCents: number) => ({
      id,
      amountCents,
      feeCents,
      netCents: amountCents - feeCents,
      currency: 'usd',
      createdAt: AT,
    });

    expect(await payments.retrieveCharge('ch_test_1')).toEqual({
      id: 'ch_test_1',
      paymentIntentId: 'pi_test_1',
      amountCents: 2_500,
      currency: 'usd',
      refundedCents: 1_000,
      payerEmail: 'backer@example.com',
      payerCountry: 'CA',
      createdAt: AT,
      balance: move('txn_test_1', 2_500, 103),
      refunds: [{ id: 're_test_1', balance: move('txn_test_2', -1_000, 0), failureBalance: null }],
      disputes: [
        {
          id: 'du_test_1',
          status: 'needs_response',
          balances: [move('txn_test_3', -2_500, 1_500)],
        },
      ],
    });
    const byPath = new Map(sent.map((url) => [url.pathname, url]));
    expect(expand(byPath.get('/v1/charges/ch_test_1')!)).toEqual(['balance_transaction']);
    expect(byPath.get('/v1/refunds')?.searchParams.get('charge')).toBe('ch_test_1');
    expect(expand(byPath.get('/v1/refunds')!)).toEqual([
      'data.balance_transaction',
      'data.failure_balance_transaction',
    ]);
    expect(byPath.get('/v1/disputes')?.searchParams.get('charge')).toBe('ch_test_1');
  });

  it('reads a charge Stripe has not settled yet, paid by someone without an address', async () => {
    const { payments } = stripeRouting({
      '/v1/charges/ch_test_1': {
        body: {
          ...charge,
          balance_transaction: null,
          billing_details: { email: null, address: null },
        },
      },
      '/v1/refunds': list('/v1/refunds', []),
      '/v1/disputes': list('/v1/disputes', []),
    });

    expect(await payments.retrieveCharge('ch_test_1')).toMatchObject({
      balance: null,
      payerEmail: null,
      payerCountry: null,
      refunds: [],
      disputes: [],
    });
  });

  it('answers null for a charge Stripe does not have, without listing anything', async () => {
    const { payments, sent } = stripeRouting({});

    expect(await payments.retrieveCharge('ch_missing')).toBeNull();
    expect(sent.map(({ pathname }) => pathname)).toEqual(['/v1/charges/ch_missing']);
  });

  it("reports a refusal to list a charge's refunds as Stripe's failure", async () => {
    const { payments } = stripeRouting({
      '/v1/charges/ch_test_1': { body: charge },
      '/v1/refunds': {
        status: 400,
        body: { error: { type: 'invalid_request_error', message: 'No such charge' } },
      },
      '/v1/disputes': disputes,
    });

    await expect(payments.retrieveCharge('ch_test_1')).rejects.toMatchObject({
      code: 'stripe_failed',
      message: 'Stripe failed: StripeInvalidRequestError, request req_test.',
    });
  });

  it('lists payments since a time, saying whether there were more than asked for', async () => {
    const intents = ['pi_test_1', 'pi_test_2', 'pi_test_3'].map((id) => ({ ...intent, id }));
    const { payments, sent } = stripeRouting({
      '/v1/payment_intents': list('/v1/payment_intents', intents),
    });
    const since = new Date('2026-12-06T10:00:00.000Z');

    const some = await payments.listPayments(since, 2);
    expect(some.payments.map(({ id }) => id)).toEqual(['pi_test_1', 'pi_test_2']);
    expect(some.complete).toBe(false);
    expect(sent[0]?.searchParams.get('created[gte]')).toBe(String(since.getTime() / 1_000));
    expect(sent[0]?.searchParams.get('limit')).toBe('3');
    expect(expand(sent[0]!)).toEqual(['data.latest_charge']);

    const all = await payments.listPayments(since, 3);
    expect(all.payments).toHaveLength(3);
    expect(all.complete).toBe(true);
  });

  it("reports a refusal to list payments as Stripe's failure", async () => {
    const { payments } = stripeRouting({
      '/v1/payment_intents': {
        status: 401,
        body: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } },
      },
    });

    await expect(payments.listPayments(AT, 10)).rejects.toBeInstanceOf(ExternalService);
  });
});

interface Call {
  readonly method: string;
  readonly path: string;
  /** The query string, which reads send their parameters in. */
  readonly query: URLSearchParams;
  readonly headers: Headers;
  /** Accounts v1's form. */
  readonly form: URLSearchParams;
  /** The body as sent, which Accounts v2 sends as JSON. */
  readonly body: string;
}

/**
 * Stripe's API, as a fetch that answers each call by its method and path, 404 for any other, and
 * keeps what was sent. Answers can change between calls.
 */
function stripeRecording(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({
      method,
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(init?.headers),
      form: new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    const answer = routes[`${method} ${url.pathname}`] ?? {
      status: 404,
      body: {
        error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such' },
      },
    };
    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status ?? 200,
        headers: { 'Content-Type': 'application/json', 'Request-Id': 'req_test' },
      }),
    );
  };
  const payments = new StripePayments({
    secretKey: TEST_SECRET_KEY,
    httpClient: Stripe.createFetchHttpClient(fetch),
  });
  return { payments, calls };
}

describe("StripePayments' connected accounts", () => {
  const ada = '00000000-0000-7000-8000-000000000001';
  const account = {
    id: 'acct_1Ada',
    object: 'account',
    country: 'CA',
    capabilities: { transfers: 'inactive' },
    payouts_enabled: false,
    details_submitted: false,
    requirements: {
      currently_due: ['business_type', 'tos_acceptance.date'],
      past_due: ['external_account'],
      disabled_reason: 'requirements.past_due',
    },
  };
  const state = {
    id: 'acct_1Ada',
    country: 'CA',
    transfers: 'inactive',
    payoutsEnabled: false,
    detailsSubmitted: false,
    requirementsDue: ['business_type', 'tos_acceptance.date', 'external_account'],
    disabledReason: 'requirements.past_due',
  };
  const platform = { id: 'acct_1Troupe', object: 'account', country: 'US' };
  const spec = (countries: string[]) => ({
    body: { id: 'US', object: 'country_spec', supported_transfer_countries: countries },
  });
  const refused = {
    status: 400,
    body: { error: { type: 'invalid_request_error', message: 'acct_1Ada cannot do that' } },
  };

  it("reads where Troupe's account can send money once, its own country first", async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/account': { body: platform },
      'GET /v1/country_specs/US': spec(['ca', 'gb']),
    });

    expect(await payments.platformAccount()).toEqual({
      country: 'US',
      transferCountries: ['US', 'CA', 'GB'],
    });
    await payments.platformAccount();

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/account',
      'GET /v1/country_specs/US',
    ]);
  });

  it("reads Troupe's account again after Stripe failed to answer", async () => {
    const routes: Record<string, { status?: number; body: unknown }> = {
      'GET /v1/account': { status: 500, body: { error: { type: 'api_error' } } },
      'GET /v1/country_specs/US': spec(['US', 'CA']),
    };
    const { payments } = stripeRecording(routes);

    await expect(payments.platformAccount()).rejects.toMatchObject({ code: 'stripe_failed' });
    routes['GET /v1/account'] = { body: platform };

    expect(await payments.platformAccount()).toEqual({
      country: 'US',
      transferCountries: ['US', 'CA'],
    });
  });

  it("makes a member's account with Accounts v2, once per key, then reads it", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v2/core/accounts': { body: { id: 'acct_1Ada', object: 'v2.core.account' } },
      'GET /v1/accounts/acct_1Ada': { body: account },
    });

    const created = await payments.createConnectedAccount({
      country: 'CA',
      email: 'ada@example.com',
      userId: ada,
      idempotencyKey: `payout-account:${ada}:request`,
    });

    expect(created).toEqual(state);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /v2/core/accounts',
      // Stripe reads v2 accounts through v1 as well, in the shape Troupe's statuses come from.
      'GET /v1/accounts/acct_1Ada',
    ]);
    const [call] = calls;
    expect(call?.headers.get('Idempotency-Key')).toBe(`payout-account:${ada}:request`);
    expect(JSON.parse(call?.body ?? '')).toEqual({
      contact_email: 'ada@example.com',
      identity: { country: 'CA' },
      dashboard: 'express',
      defaults: {
        responsibilities: { fees_collector: 'application', losses_collector: 'application' },
      },
      configuration: {
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
      },
      metadata: { troupe_user_id: ada },
    });
  });

  it("answers country_unsupported where Stripe won't make an account only to receive", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v2/core/accounts': {
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            code: 'capability_not_available_without_other_capability',
            message: 'acct_1Ada needs card_payments',
          },
        },
      },
    });

    const failure = await payments
      .createConnectedAccount({
        country: 'GB',
        email: 'ada@example.com',
        userId: ada,
        idempotencyKey: `payout-account:${ada}:request`,
      })
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(Validation);
    expect(failure).toMatchObject({
      code: 'country_unsupported',
      fieldErrors: [{ path: 'country', message: "Payouts to GB aren't supported." }],
    });
    expect(calls).toHaveLength(1);
  });

  it('fails when Stripe made an account it then has no account by', async () => {
    const { payments } = stripeRecording({
      'POST /v2/core/accounts': { body: { id: 'acct_1Ada', object: 'v2.core.account' } },
    });

    await expect(
      payments.createConnectedAccount({
        country: 'CA',
        email: 'ada@example.com',
        userId: ada,
        idempotencyKey: `payout-account:${ada}:request`,
      }),
    ).rejects.toThrow('Stripe made account acct_1Ada, then had no such one.');
  });

  it('reads an account, and answers null for one Stripe does not have', async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/accounts/acct_1Ada': {
        body: { ...account, capabilities: {}, requirements: null },
      },
    });

    expect(await payments.retrieveConnectedAccount('acct_1Ada')).toEqual({
      ...state,
      transfers: null,
      requirementsDue: [],
      disabledReason: null,
    });
    expect(await payments.retrieveConnectedAccount('acct_1Gone')).toBeNull();
    expect(calls.map(({ path }) => path)).toEqual([
      '/v1/accounts/acct_1Ada',
      '/v1/accounts/acct_1Gone',
    ]);
  });

  it('refuses an account Stripe answered without its country', async () => {
    const { country, ...nowhere } = account;
    void country;
    const { payments } = stripeRecording({ 'GET /v1/accounts/acct_1Ada': { body: nowhere } });

    await expect(payments.retrieveConnectedAccount('acct_1Ada')).rejects.toThrow(
      'Stripe answered with account acct_1Ada without its country.',
    );
  });

  const accountLink = (url: string) => ({
    body: {
      object: 'v2.core.account_link',
      account: 'acct_1Ada',
      url,
      created: AT.toISOString(),
      expires_at: seconds(300).toISOString(),
    },
  });

  it('makes an onboarding link with Account Links v2 that brings the member back', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v2/core/account_links': accountLink('https://connect.stripe.com/setup/e/acct_1Ada/a'),
    });

    const link = await payments.createOnboardingLink('acct_1Ada', {
      returnUrl: 'https://app.example.com/settings/payouts',
      refreshUrl: 'https://app.example.com/settings/payouts?link=expired',
    });

    expect(link).toEqual({
      url: 'https://connect.stripe.com/setup/e/acct_1Ada/a',
      expiresAt: seconds(300),
    });
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      account: 'acct_1Ada',
      use_case: {
        type: 'account_onboarding',
        account_onboarding: {
          return_url: 'https://app.example.com/settings/payouts',
          refresh_url: 'https://app.example.com/settings/payouts?link=expired',
        },
      },
    });
  });

  it("makes a link to the member's Express dashboard with Account Links v2", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v2/core/account_links': accountLink('https://connect.stripe.com/express_dashboard/b'),
    });

    const link = await payments.createDashboardLink(
      'acct_1Ada',
      'https://app.example.com/settings/payouts?link=expired',
    );

    expect(link).toEqual({
      url: 'https://connect.stripe.com/express_dashboard/b',
      expiresAt: seconds(300),
    });
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      account: 'acct_1Ada',
      use_case: {
        type: 'account_dashboard',
        account_dashboard: { refresh_url: 'https://app.example.com/settings/payouts?link=expired' },
      },
    });
  });

  const refusals: [string, string, (payments: StripePayments) => Promise<unknown>][] = [
    [
      'making an account',
      'POST /v2/core/accounts',
      (payments) =>
        payments.createConnectedAccount({
          country: 'CA',
          email: 'ada@example.com',
          userId: ada,
          idempotencyKey: `payout-account:${ada}:request`,
        }),
    ],
    [
      'making an onboarding link',
      'POST /v2/core/account_links',
      (payments) =>
        payments.createOnboardingLink('acct_1Ada', {
          returnUrl: 'https://app.example.com/settings/payouts',
          refreshUrl: 'https://app.example.com/settings/payouts?link=expired',
        }),
    ],
    [
      'making a dashboard link',
      'POST /v2/core/account_links',
      (payments) =>
        payments.createDashboardLink('acct_1Ada', 'https://app.example.com/settings/payouts'),
    ],
    [
      'reading an account',
      'GET /v1/accounts/acct_1Ada',
      (payments) => payments.retrieveConnectedAccount('acct_1Ada'),
    ],
    [
      "reading an account's balance",
      'GET /v1/balance',
      (payments) => payments.retrieveConnectedBalance('acct_1Ada'),
    ],
    [
      "listing an account's payouts to its bank",
      'GET /v1/payouts',
      (payments) => payments.listBankPayouts('acct_1Ada', 10),
    ],
  ];

  it('reads what the account holds, and its payouts to the bank, on the account itself (#149)', async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/balance': {
        body: {
          object: 'balance',
          livemode: false,
          available: [{ amount: 64_000, currency: 'cad', source_types: { card: 64_000 } }],
          pending: [
            { amount: 1_250, currency: 'cad', source_types: { card: 1_250 } },
            { amount: -300, currency: 'usd', source_types: { card: -300 } },
          ],
        },
      },
      'GET /v1/payouts': {
        body: {
          object: 'list',
          url: '/v1/payouts',
          has_more: false,
          data: [
            {
              id: 'po_1Second',
              object: 'payout',
              amount: 20_000,
              currency: 'cad',
              status: 'in_transit',
              arrival_date: AT.getTime() / 1_000 + 2 * 86_400,
              created: AT.getTime() / 1_000,
            },
            {
              id: 'po_1First',
              object: 'payout',
              amount: 9_500,
              currency: 'cad',
              status: 'paid',
              arrival_date: AT.getTime() / 1_000 - 86_400,
              created: AT.getTime() / 1_000 - 3 * 86_400,
            },
          ],
        },
      },
    });

    expect(await payments.retrieveConnectedBalance('acct_1Ada')).toEqual({
      available: [{ currency: 'cad', amountCents: 64_000 }],
      pending: [
        { currency: 'cad', amountCents: 1_250 },
        { currency: 'usd', amountCents: -300 },
      ],
    });
    expect(await payments.listBankPayouts('acct_1Ada', 10)).toEqual([
      {
        amountCents: 20_000,
        currency: 'cad',
        status: 'in_transit',
        arrivalDate: new Date(AT.getTime() + 2 * 86_400_000),
        createdAt: AT,
      },
      {
        amountCents: 9_500,
        currency: 'cad',
        status: 'paid',
        arrivalDate: new Date(AT.getTime() - 86_400_000),
        createdAt: new Date(AT.getTime() - 3 * 86_400_000),
      },
    ]);

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/balance',
      'GET /v1/payouts',
    ]);
    for (const call of calls) expect(call.headers.get('Stripe-Account')).toBe('acct_1Ada');
    expect(calls[1]?.query.get('limit')).toBe('10');
  });

  it('refuses a payout in a status Stripe never documented, rather than guess', async () => {
    const { payments } = stripeRecording({
      'GET /v1/payouts': {
        body: {
          object: 'list',
          url: '/v1/payouts',
          has_more: false,
          data: [
            {
              id: 'po_1Odd',
              object: 'payout',
              amount: 100,
              currency: 'cad',
              status: 'teleported',
              arrival_date: AT.getTime() / 1_000,
              created: AT.getTime() / 1_000,
            },
          ],
        },
      },
    });

    await expect(payments.listBankPayouts('acct_1Ada', 10)).rejects.toThrow(
      'Stripe answered with payout po_1Odd in status teleported.',
    );
  });

  it.each(refusals)(
    "reports a refusal %s as Stripe's failure, with its request but not Stripe's words",
    async (_case, route, call) => {
      const { payments } = stripeRecording({ [route]: refused });

      const failure = await call(payments).catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(ExternalService);
      expect(failure).toMatchObject({
        code: 'stripe_failed',
        message: 'Stripe failed: StripeInvalidRequestError, request req_test.',
      });
    },
  );
});

describe("StripePayments' backers (#97)", () => {
  const metadata = {
    troupe_project_id: '00000000-0000-7000-8000-000000000001',
    troupe_pledge_id: '00000000-0000-7000-8000-000000000002',
  };
  const session = {
    id: 'cs_test_1',
    object: 'checkout.session',
    mode: 'setup',
    status: 'open',
    url: 'https://checkout.stripe.com/c/pay/cs_test_1',
    expires_at: AT.getTime() / 1_000 + 3_600,
    customer: 'cus_1Backer',
    metadata,
    setup_intent: 'seti_1',
  };
  const refused = {
    status: 400,
    body: { error: { type: 'invalid_request_error', message: 'cus_1Backer cannot do that' } },
  };

  function openCheckout(payments: StripePayments) {
    return payments.createSetupCheckout({
      customerId: 'cus_1Backer',
      currency: 'usd',
      successUrl: 'https://app.example.com/p/page?pledged=1',
      cancelUrl: 'https://app.example.com/p/page',
      expiresAt: seconds(3_600),
      metadata,
      idempotencyKey: 'pledge:1:checkout',
    });
  }

  it("makes a backer's customer, once per key", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/customers': { body: { id: 'cus_1Backer', object: 'customer' } },
    });

    const customer = await payments.createCustomer({
      email: 'backer@example.com',
      metadata,
      idempotencyKey: 'pledge:1:customer',
    });

    expect(customer).toEqual({ id: 'cus_1Backer' });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:1:customer');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      email: 'backer@example.com',
      'metadata[troupe_project_id]': metadata.troupe_project_id,
      'metadata[troupe_pledge_id]': metadata.troupe_pledge_id,
    });
  });

  it('opens a Checkout that saves a card and charges nothing, until the time Troupe sets', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/checkout/sessions': { body: session },
    });

    expect(await openCheckout(payments)).toEqual({
      id: 'cs_test_1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_1',
      expiresAt: seconds(3_600),
    });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:1:checkout');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      mode: 'setup',
      customer: 'cus_1Backer',
      currency: 'usd',
      'allowed_payment_method_types[0]': 'card',
      success_url: 'https://app.example.com/p/page?pledged=1',
      cancel_url: 'https://app.example.com/p/page',
      expires_at: String(AT.getTime() / 1_000 + 3_600),
      'metadata[troupe_project_id]': metadata.troupe_project_id,
      'metadata[troupe_pledge_id]': metadata.troupe_pledge_id,
      'setup_intent_data[metadata][troupe_project_id]': metadata.troupe_project_id,
      'setup_intent_data[metadata][troupe_pledge_id]': metadata.troupe_pledge_id,
    });
  });

  it('refuses a Checkout Stripe answered without its page', async () => {
    const { payments } = stripeRecording({
      'POST /v1/checkout/sessions': { body: { ...session, url: null } },
    });

    await expect(openCheckout(payments)).rejects.toThrow('without its page');
  });

  it('reads a Checkout with the card its SetupIntent saved', async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/checkout/sessions/cs_test_1': {
        body: {
          ...session,
          status: 'complete',
          setup_intent: {
            id: 'seti_1',
            object: 'setup_intent',
            status: 'succeeded',
            payment_method: 'pm_1Card',
          },
        },
      },
    });

    expect(await payments.retrieveSetupCheckout('cs_test_1')).toEqual({
      id: 'cs_test_1',
      status: 'complete',
      customerId: 'cus_1Backer',
      metadata,
      setupIntentId: 'seti_1',
      paymentMethodId: 'pm_1Card',
    });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/checkout/sessions/cs_test_1',
    ]);
  });

  it("reads no card before its SetupIntent succeeded, and null for a Checkout Stripe doesn't have", async () => {
    const pending = {
      id: 'seti_1',
      object: 'setup_intent',
      status: 'requires_payment_method',
      payment_method: 'pm_1Card',
    };
    const { payments } = stripeRecording({
      'GET /v1/checkout/sessions/cs_test_1': { body: { ...session, setup_intent: pending } },
      'GET /v1/checkout/sessions/cs_test_2': {
        body: { ...session, id: 'cs_test_2', status: 'expired', setup_intent: null },
      },
    });

    expect(await payments.retrieveSetupCheckout('cs_test_1')).toMatchObject({
      status: 'open',
      setupIntentId: 'seti_1',
      paymentMethodId: null,
    });
    expect(await payments.retrieveSetupCheckout('cs_test_2')).toMatchObject({
      status: 'expired',
      setupIntentId: null,
      paymentMethodId: null,
    });
    expect(await payments.retrieveSetupCheckout('cs_test_gone')).toBeNull();
  });

  it('takes a card off its customer, and leaves one already off or gone', async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/payment_methods/pm_1Card': {
        body: { id: 'pm_1Card', object: 'payment_method', customer: 'cus_1Backer' },
      },
      'POST /v1/payment_methods/pm_1Card/detach': {
        body: { id: 'pm_1Card', object: 'payment_method', customer: null },
      },
      'GET /v1/payment_methods/pm_1Off': {
        body: { id: 'pm_1Off', object: 'payment_method', customer: null },
      },
    });

    await payments.detachPaymentMethod('pm_1Card');
    await payments.detachPaymentMethod('pm_1Off');
    await payments.detachPaymentMethod('pm_1Gone');

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/payment_methods/pm_1Card',
      'POST /v1/payment_methods/pm_1Card/detach',
      'GET /v1/payment_methods/pm_1Off',
      'GET /v1/payment_methods/pm_1Gone',
    ]);
  });

  it.each([
    ['making a customer', 'POST /v1/customers'],
    ['opening a Checkout', 'POST /v1/checkout/sessions'],
    ['reading a Checkout', 'GET /v1/checkout/sessions/cs_test_1'],
    ['taking a card off', 'POST /v1/payment_methods/pm_1Card/detach'],
  ])("reports a refusal %s as Stripe's failure, without Stripe's words", async (_case, route) => {
    const { payments } = stripeRecording({
      'GET /v1/payment_methods/pm_1Card': {
        body: { id: 'pm_1Card', object: 'payment_method', customer: 'cus_1Backer' },
      },
      [route]: refused,
    });
    const calls = {
      'POST /v1/customers': () =>
        payments.createCustomer({ email: 'backer@example.com', metadata, idempotencyKey: 'k' }),
      'POST /v1/checkout/sessions': () => openCheckout(payments),
      'GET /v1/checkout/sessions/cs_test_1': () => payments.retrieveSetupCheckout('cs_test_1'),
      'POST /v1/payment_methods/pm_1Card/detach': () => payments.detachPaymentMethod('pm_1Card'),
    } as Record<string, () => Promise<unknown>>;

    const failure = await calls[route]?.().catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(ExternalService);
    expect(failure).toMatchObject({
      code: 'stripe_failed',
      message: 'Stripe failed: StripeInvalidRequestError, request req_test.',
    });
  });
});

describe("StripePayments' charges (#98)", () => {
  const tag = {
    troupe_project_id: '00000000-0000-7000-8000-000000000001',
    troupe_income_kind: 'pledge',
    troupe_source_key: 'backing',
    troupe_origin_id: '00000000-0000-7000-8000-000000000002',
  };
  const intent = {
    id: 'pi_1Pledge',
    object: 'payment_intent',
    status: 'succeeded',
    amount: 3_000,
    currency: 'usd',
    metadata: tag,
    last_payment_error: null,
  };
  const session = {
    id: 'cs_test_pay',
    object: 'checkout.session',
    mode: 'payment',
    status: 'open',
    payment_status: 'unpaid',
    payment_intent: null,
    url: 'https://checkout.stripe.com/c/pay/cs_test_pay',
    expires_at: AT.getTime() / 1_000 + 86_400,
    customer: 'cus_1Backer',
    metadata: { troupe_pledge_id: tag.troupe_origin_id },
  };
  const declined = {
    status: 402,
    body: {
      error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' },
    },
  };
  const confirmPath = 'POST /v1/payment_intents/pi_1Pledge/confirm';

  function confirm(payments: StripePayments) {
    return payments.confirmOffSessionPayment('pi_1Pledge', 'pledge:2:confirm');
  }

  it("makes a pledge's payment with its saved card, without confirming it, once per key", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/payment_intents': { body: { ...intent, status: 'requires_confirmation' } },
    });

    const made = await payments.createOffSessionPayment({
      customerId: 'cus_1Backer',
      paymentMethodId: 'pm_1Card',
      amountCents: 3_000,
      currency: 'usd',
      description: 'Your pledge to Night Market',
      metadata: tag,
      idempotencyKey: 'pledge:2:payment',
    });

    expect(made).toEqual({ id: 'pi_1Pledge' });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:2:payment');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      amount: '3000',
      currency: 'usd',
      customer: 'cus_1Backer',
      payment_method: 'pm_1Card',
      'allowed_payment_method_types[0]': 'card',
      description: 'Your pledge to Night Market',
      'metadata[troupe_project_id]': tag.troupe_project_id,
      'metadata[troupe_income_kind]': 'pledge',
      'metadata[troupe_source_key]': 'backing',
      'metadata[troupe_origin_id]': tag.troupe_origin_id,
    });
  });

  it.each([
    ['succeeded', null, { status: 'succeeded' }],
    ['processing', null, { status: 'processing' }],
    ['requires_capture', null, { status: 'processing' }],
    ['requires_action', null, { status: 'failed', code: 'authentication_required' }],
    ['requires_payment_method', 'card_declined', { status: 'failed', code: 'card_declined' }],
    ['requires_payment_method', null, { status: 'failed', code: 'card_error' }],
    ['canceled', null, { status: 'failed', code: 'card_error' }],
    ['some_new_status', null, { status: 'processing' }],
  ])('confirms off session: %s, with %s as the error, is %j', async (status, code, outcome) => {
    const last = code === null ? null : { type: 'card_error', code };
    const { payments, calls } = stripeRecording({
      [confirmPath]: { body: { ...intent, status, last_payment_error: last } },
    });

    expect(await confirm(payments)).toEqual(outcome);
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:2:confirm');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({ off_session: 'true' });
  });

  it("reads a declined card as a failed charge, by Stripe's code alone", async () => {
    const { payments } = stripeRecording({ [confirmPath]: declined });

    expect(await confirm(payments)).toEqual({ status: 'failed', code: 'card_declined' });
  });

  it('reads how a payment confirmed before ended, when the answer to that was lost', async () => {
    const { payments, calls } = stripeRecording({
      [confirmPath]: {
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            code: 'payment_intent_unexpected_state',
            message: 'This PaymentIntent has already succeeded.',
          },
        },
      },
      'GET /v1/payment_intents/pi_1Pledge': { body: intent },
    });

    expect(await confirm(payments)).toEqual({ status: 'succeeded' });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      confirmPath,
      'GET /v1/payment_intents/pi_1Pledge',
    ]);
  });

  it("opens a Checkout to pay a pledge, with the payment's own description and tag", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/checkout/sessions': { body: session },
    });

    const opened = await payments.createPaymentCheckout({
      customerId: 'cus_1Backer',
      amountCents: 3_000,
      currency: 'usd',
      description: 'Your pledge to Night Market',
      successUrl: 'https://app.example.com/pledges?paid=1',
      cancelUrl: 'https://app.example.com/pledges',
      expiresAt: seconds(86_400),
      metadata: session.metadata,
      paymentMetadata: tag,
      idempotencyKey: 'pledge:2:pay:1',
    });

    expect(opened).toEqual({ id: session.id, url: session.url, expiresAt: seconds(86_400) });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:2:pay:1');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      mode: 'payment',
      customer: 'cus_1Backer',
      'allowed_payment_method_types[0]': 'card',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': '3000',
      'line_items[0][price_data][product_data][name]': 'Your pledge to Night Market',
      success_url: 'https://app.example.com/pledges?paid=1',
      cancel_url: 'https://app.example.com/pledges',
      expires_at: String(AT.getTime() / 1_000 + 86_400),
      'metadata[troupe_pledge_id]': tag.troupe_origin_id,
      'payment_intent_data[description]': 'Your pledge to Night Market',
      'payment_intent_data[metadata][troupe_project_id]': tag.troupe_project_id,
      'payment_intent_data[metadata][troupe_income_kind]': 'pledge',
      'payment_intent_data[metadata][troupe_source_key]': 'backing',
      'payment_intent_data[metadata][troupe_origin_id]': tag.troupe_origin_id,
    });
  });

  it("reads a paid Checkout with its payment, and null for one Stripe doesn't have", async () => {
    const { payments } = stripeRecording({
      'GET /v1/checkout/sessions/cs_test_pay': {
        body: { ...session, status: 'complete', payment_status: 'paid', payment_intent: 'pi_1' },
      },
    });

    expect(await payments.retrievePaymentCheckout('cs_test_pay')).toEqual({
      id: 'cs_test_pay',
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentId: 'pi_1',
      metadata: session.metadata,
      // Its page is gone once it ended.
      url: null,
      expiresAt: seconds(86_400),
    });
    expect(await payments.retrievePaymentCheckout('cs_test_gone')).toBeNull();
  });

  it('reads the page of a Checkout still open, which Troupe never keeps (#43)', async () => {
    const { payments } = stripeRecording({
      'GET /v1/checkout/sessions/cs_test_pay': { body: session },
    });

    expect(await payments.retrievePaymentCheckout('cs_test_pay')).toMatchObject({
      status: 'open',
      url: session.url,
      expiresAt: seconds(86_400),
    });
  });

  it('opens a Checkout for a payer with no customer, grouped with the transfers it funds (#43)', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/checkout/sessions': { body: session },
    });

    await payments.createPaymentCheckout({
      customerId: null,
      amountCents: 10_000,
      currency: 'usd',
      description: 'Share of Studio rental',
      successUrl: 'https://app.example.com/contributions?paid=1',
      cancelUrl: 'https://app.example.com/contributions',
      expiresAt: seconds(86_400),
      metadata: { troupe_contribution_id: 'c1' },
      paymentMetadata: { troupe_contribution_id: 'c1' },
      transferGroup: 'cost_1',
      idempotencyKey: 'contribution:c1:pay:1',
    });

    const form = Object.fromEntries(calls[0]?.form ?? []);
    expect(form).not.toHaveProperty('customer');
    expect(form).toMatchObject({
      mode: 'payment',
      'payment_intent_data[transfer_group]': 'cost_1',
      'payment_intent_data[metadata][troupe_contribution_id]': 'c1',
    });
  });

  it('expires an open Checkout, and says how one that already ended did', async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/checkout/sessions/cs_test_pay': { body: session },
      'POST /v1/checkout/sessions/cs_test_pay/expire': { body: { ...session, status: 'expired' } },
      'GET /v1/checkout/sessions/cs_test_done': {
        body: { ...session, id: 'cs_test_done', status: 'complete' },
      },
    });

    expect(await payments.expireCheckoutSession('cs_test_pay')).toBe('expired');
    expect(await payments.expireCheckoutSession('cs_test_done')).toBe('complete');
    expect(await payments.expireCheckoutSession('cs_test_gone')).toBeNull();
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/checkout/sessions/cs_test_pay',
      'POST /v1/checkout/sessions/cs_test_pay/expire',
      'GET /v1/checkout/sessions/cs_test_done',
      'GET /v1/checkout/sessions/cs_test_gone',
    ]);
  });

  it('reads the Checkout again when it ended as Troupe expired it', async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/checkout/sessions/cs_test_pay': { body: session },
      'POST /v1/checkout/sessions/cs_test_pay/expire': {
        status: 400,
        body: { error: { type: 'invalid_request_error', message: 'Only open sessions expire.' } },
      },
    });

    expect(await payments.expireCheckoutSession('cs_test_pay')).toBe('open');
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/checkout/sessions/cs_test_pay',
      'POST /v1/checkout/sessions/cs_test_pay/expire',
      'GET /v1/checkout/sessions/cs_test_pay',
    ]);
  });

  it('refunds part of a payment, once per key', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/refunds': {
        body: { id: 're_1', object: 'refund', amount: 2_883, status: 'succeeded' },
      },
    });

    const refund = await payments.refundPayment({
      paymentIntentId: 'pi_1Pledge',
      amountCents: 2_883,
      metadata: { troupe_pledge_id: tag.troupe_origin_id },
      idempotencyKey: 'pledge:2:refund:2883',
    });

    expect(refund).toEqual({ id: 're_1', amountCents: 2_883, status: 'succeeded' });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:2:refund:2883');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      payment_intent: 'pi_1Pledge',
      amount: '2883',
      'metadata[troupe_pledge_id]': tag.troupe_origin_id,
    });
  });

  it('cancels a payment it never confirmed (#99), once per key', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/payment_intents/pi_1Pledge/cancel': { body: { ...intent, status: 'canceled' } },
    });

    expect(await payments.cancelPayment('pi_1Pledge', 'pledge:2:cancel')).toBe('canceled');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('pledge:2:cancel');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({ cancellation_reason: 'abandoned' });
  });

  it("says how a payment that got further stands, and null for one Stripe doesn't have", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/payment_intents/pi_1Pledge/cancel': {
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            code: 'payment_intent_unexpected_state',
            message: 'You cannot cancel this PaymentIntent because it has a status of succeeded.',
          },
        },
      },
      'GET /v1/payment_intents/pi_1Pledge': { body: intent },
    });

    expect(await payments.cancelPayment('pi_1Pledge', 'pledge:2:cancel')).toBe('succeeded');
    expect(await payments.cancelPayment('pi_1Gone', 'pledge:3:cancel')).toBeNull();
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /v1/payment_intents/pi_1Pledge/cancel',
      'GET /v1/payment_intents/pi_1Pledge',
      'POST /v1/payment_intents/pi_1Gone/cancel',
      'GET /v1/payment_intents/pi_1Gone',
    ]);
  });

  it("reports any other refusal to cancel as Stripe's failure, without Stripe's words", async () => {
    const refusal = {
      status: 401,
      body: { error: { type: 'authentication_error', message: 'Invalid API Key provided' } },
    };
    const { payments } = stripeRecording({
      'POST /v1/payment_intents/pi_1Pledge/cancel': refusal,
    });
    const { payments: reading } = stripeRecording({
      'POST /v1/payment_intents/pi_1Pledge/cancel': {
        status: 400,
        body: { error: { type: 'invalid_request_error', message: 'Not now' } },
      },
      'GET /v1/payment_intents/pi_1Pledge': refusal,
    });

    for (const refused of [payments, reading]) {
      const failure = await refused
        .cancelPayment('pi_1Pledge', 'pledge:2:cancel')
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(ExternalService);
      expect(failure).toMatchObject({
        code: 'stripe_failed',
        message: 'Stripe failed: StripeAuthenticationError, request req_test.',
      });
    }
  });

  it.each([
    ['making a payment', 'POST /v1/payment_intents'],
    ['confirming one', confirmPath],
    ['opening a Checkout', 'POST /v1/checkout/sessions'],
    ['refunding', 'POST /v1/refunds'],
  ])("reports a refusal %s as Stripe's failure, without Stripe's words", async (_case, route) => {
    const { payments } = stripeRecording({
      [route]: {
        status: 400,
        body: { error: { type: 'invalid_request_error', message: 'cus_1Backer cannot do that' } },
      },
    });
    const calls: Record<string, () => Promise<unknown>> = {
      'POST /v1/payment_intents': () =>
        payments.createOffSessionPayment({
          customerId: 'cus_1Backer',
          paymentMethodId: 'pm_1Card',
          amountCents: 3_000,
          currency: 'usd',
          description: 'Pledge',
          metadata: tag,
          idempotencyKey: 'k',
        }),
      [confirmPath]: () => confirm(payments),
      'POST /v1/checkout/sessions': () =>
        payments.createPaymentCheckout({
          customerId: 'cus_1Backer',
          amountCents: 3_000,
          currency: 'usd',
          description: 'Pledge',
          successUrl: 'https://app.example.com/pledges?paid=1',
          cancelUrl: 'https://app.example.com/pledges',
          expiresAt: seconds(86_400),
          metadata: {},
          paymentMetadata: tag,
          idempotencyKey: 'k',
        }),
      'POST /v1/refunds': () =>
        payments.refundPayment({
          paymentIntentId: 'pi_1Pledge',
          amountCents: 100,
          metadata: {},
          idempotencyKey: 'k',
        }),
    };

    const failure = await calls[route]?.().catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(ExternalService);
    expect(failure).toMatchObject({
      code: 'stripe_failed',
      message: 'Stripe failed: StripeInvalidRequestError, request req_test.',
    });
  });
});

describe("StripePayments' transfers (#44)", () => {
  const transfer = {
    id: 'tr_1Studio',
    object: 'transfer',
    amount: 9_680,
    currency: 'usd',
    balance_transaction: 'txn_1Transfer',
    destination: 'acct_1Grace',
    source_transaction: 'ch_1Share',
    transfer_group: 'cost_00000000-0000-7000-8000-000000000003',
    metadata: { troupe_contribution_id: '00000000-0000-7000-8000-000000000004' },
    amount_reversed: 0,
    reversals: {
      object: 'list',
      url: '/v1/transfers/tr_1Studio/reversals',
      has_more: false,
      data: [],
    },
    created: AT.getTime() / 1_000,
  };
  const sending = {
    destination: 'acct_1Grace',
    amountCents: 9_680,
    currency: 'usd',
    sourceChargeId: 'ch_1Share',
    group: transfer.transfer_group,
    metadata: transfer.metadata,
    idempotencyKey: 'contribution:00000000-0000-7000-8000-000000000004:release',
  } as const;
  const record = {
    id: 'tr_1Studio',
    amountCents: 9_680,
    currency: 'usd',
    balanceTransactionId: 'txn_1Transfer',
    metadata: transfer.metadata,
    createdAt: AT,
    amountReversedCents: 0,
    reversals: [],
  };

  it("sends a share's money from its own charge to the buyer, grouped by cost, once per key", async () => {
    const { payments, calls } = stripeRecording({ 'POST /v1/transfers': { body: transfer } });

    expect(await payments.createTransfer(sending)).toEqual(record);
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe(sending.idempotencyKey);
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      destination: 'acct_1Grace',
      amount: '9680',
      currency: 'usd',
      source_transaction: 'ch_1Share',
      transfer_group: transfer.transfer_group,
      'metadata[troupe_contribution_id]': transfer.metadata.troupe_contribution_id,
    });
  });

  it("lists a cost's transfers by their group, to send none twice once Stripe forgot a key", async () => {
    const { payments, sent } = stripeRouting({
      '/v1/transfers': {
        body: {
          object: 'list',
          url: '/v1/transfers',
          has_more: false,
          data: [transfer, { ...transfer, id: 'tr_2Studio', balance_transaction: { id: 'txn_2' } }],
        },
      },
    });

    expect(await payments.listTransfers(transfer.transfer_group)).toEqual([
      record,
      { ...record, id: 'tr_2Studio', balanceTransactionId: 'txn_2' },
    ]);
    expect(sent[0]?.searchParams.get('transfer_group')).toBe(transfer.transfer_group);
    expect(sent[0]?.searchParams.get('limit')).toBe('100');
  });

  it("refuses a transfer Stripe answered without its balance transaction, and reports a refusal as Stripe's failure", async () => {
    const { payments: unread } = stripeRecording({
      'POST /v1/transfers': { body: { ...transfer, balance_transaction: null } },
    });
    expect(await unread.createTransfer(sending).catch((e: unknown) => e)).toMatchObject({
      code: 'stripe_failed',
      message: 'Stripe made transfer tr_1Studio without a balance transaction.',
    });
    const refusal = {
      status: 400,
      body: { error: { type: 'invalid_request_error', message: 'acct_1Grace cannot receive' } },
    };
    const { payments: refused } = stripeRecording({ 'POST /v1/transfers': refusal });
    const { payments: unlisted } = stripeRouting({ '/v1/transfers': refusal });
    for (const failure of [
      await refused.createTransfer(sending).catch((e: unknown) => e),
      await unlisted.listTransfers(transfer.transfer_group).catch((e: unknown) => e),
    ]) {
      expect(failure).toBeInstanceOf(ExternalService);
      expect(failure).toMatchObject({
        code: 'stripe_failed',
        message: 'Stripe failed: StripeInvalidRequestError, request req_test.',
      });
    }
  });
});

describe("StripePayments' payout transfers and reversals (#40)", () => {
  const created = AT.getTime() / 1_000;
  const reversal = {
    id: 'trr_1Refund',
    object: 'transfer_reversal',
    amount: 2_500,
    currency: 'usd',
    balance_transaction: 'txn_1Back',
    transfer: 'tr_1Payout',
    metadata: { troupe_reversal_id: '00000000-0000-7000-8000-000000000009' },
    created,
  };
  const reversals = {
    object: 'list',
    url: '/v1/transfers/tr_1Payout/reversals',
    has_more: false,
    data: [reversal],
  };
  const transfer = {
    id: 'tr_1Payout',
    object: 'transfer',
    amount: 5_000,
    amount_reversed: 2_500,
    currency: 'usd',
    balance_transaction: 'txn_1Transfer',
    destination: 'acct_1Grace',
    source_transaction: null,
    transfer_group: 'payout_00000000-0000-7000-8000-000000000002',
    metadata: { troupe_transfer_id: '00000000-0000-7000-8000-000000000003' },
    reversals,
    reversed: false,
    created,
  };
  const back = {
    id: 'trr_1Refund',
    amountCents: 2_500,
    balanceTransactionId: 'txn_1Back',
    metadata: reversal.metadata,
    createdAt: AT,
  };
  const reversing = {
    transferId: 'tr_1Payout',
    amountCents: 2_500,
    metadata: reversal.metadata,
    idempotencyKey: 'reversal:00000000-0000-7000-8000-000000000009',
  } as const;

  it("sends a member's cut from Troupe's own balance, grouped by payout, with no charge as its source", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/transfers': {
        body: { ...transfer, amount_reversed: 0, reversals: { ...reversals, data: [] } },
      },
    });

    expect(
      await payments.createTransfer({
        destination: 'acct_1Grace',
        amountCents: 5_000,
        currency: 'usd',
        group: transfer.transfer_group,
        metadata: transfer.metadata,
        idempotencyKey: 'transfer:00000000-0000-7000-8000-000000000003:5000',
      }),
    ).toMatchObject({ id: 'tr_1Payout', amountReversedCents: 0, reversals: [] });
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      destination: 'acct_1Grace',
      amount: '5000',
      currency: 'usd',
      transfer_group: transfer.transfer_group,
      'metadata[troupe_transfer_id]': transfer.metadata.troupe_transfer_id,
    });
  });

  it("reads a transfer with what came back of it, and null for one Stripe doesn't have", async () => {
    const { payments, calls } = stripeRecording({
      'GET /v1/transfers/tr_1Payout': { body: transfer },
    });

    expect(await payments.retrieveTransfer('tr_1Payout')).toEqual({
      id: 'tr_1Payout',
      amountCents: 5_000,
      currency: 'usd',
      balanceTransactionId: 'txn_1Transfer',
      metadata: transfer.metadata,
      createdAt: AT,
      amountReversedCents: 2_500,
      reversals: [back],
    });
    expect(await payments.retrieveTransfer('tr_1Gone')).toBeNull();
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/transfers/tr_1Payout',
      'GET /v1/transfers/tr_1Gone',
    ]);
  });

  it('reads every reversal of a transfer that gave back more than ten times', async () => {
    const many = Array.from({ length: 11 }, (_, n) => ({
      ...reversal,
      id: `trr_${String(n)}Refund`,
      amount: 100,
      balance_transaction: `txn_${String(n)}Back`,
    }));
    const { payments, calls } = stripeRecording({
      'GET /v1/transfers/tr_1Payout': {
        body: {
          ...transfer,
          amount_reversed: 1_100,
          reversals: { ...reversals, data: many.slice(0, 10), has_more: true },
        },
      },
      'GET /v1/transfers/tr_1Payout/reversals': { body: { ...reversals, data: many } },
    });

    const read = await payments.retrieveTransfer('tr_1Payout');

    expect(read?.amountReversedCents).toBe(1_100);
    expect(read?.reversals.map(({ id }) => id)).toEqual(many.map(({ id }) => id));
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/transfers/tr_1Payout',
      'GET /v1/transfers/tr_1Payout/reversals',
    ]);
  });

  it("takes a member's part of a refund back from their transfer, once per key", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/transfers/tr_1Payout/reversals': { body: reversal },
    });

    expect(await payments.reverseTransfer(reversing)).toEqual(back);
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe(reversing.idempotencyKey);
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      amount: '2500',
      'metadata[troupe_reversal_id]': reversal.metadata.troupe_reversal_id,
    });
  });

  it("answers null when the member's account holds too little to give back, and reports any other refusal as Stripe's failure", async () => {
    const refusing = (code: string) => ({
      status: 400,
      body: { error: { type: 'invalid_request_error', code, message: 'acct_1Grace cannot' } },
    });
    for (const code of ['balance_insufficient', 'insufficient_funds']) {
      const { payments } = stripeRecording({
        'POST /v1/transfers/tr_1Payout/reversals': refusing(code),
      });
      expect(await payments.reverseTransfer(reversing)).toBeNull();
    }
    const { payments: refused } = stripeRecording({
      'POST /v1/transfers/tr_1Payout/reversals': refusing('transfer_already_reversed'),
    });
    const { payments: unlisted } = stripeRecording({
      'GET /v1/transfers/tr_1Payout': {
        body: { ...transfer, reversals: { ...reversals, has_more: true } },
      },
      'GET /v1/transfers/tr_1Payout/reversals': refusing('parameter_invalid_integer'),
    });
    for (const [failure, code] of [
      [
        await refused.reverseTransfer(reversing).catch((e: unknown) => e),
        'transfer_already_reversed',
      ],
      [
        await unlisted.retrieveTransfer('tr_1Payout').catch((e: unknown) => e),
        'parameter_invalid_integer',
      ],
    ] as const) {
      expect(failure).toBeInstanceOf(ExternalService);
      expect(failure).toMatchObject({
        code: 'stripe_failed',
        message: `Stripe failed: StripeInvalidRequestError (${code}), request req_test.`,
      });
    }
  });
});

describe("StripePayments' offers (#38)", () => {
  const PRODUCT = 'troupe_offer_00000000-0000-7000-8000-0000000000c1';
  const metadata = {
    troupe_project_id: '00000000-0000-7000-8000-000000000001',
    troupe_offer_id: '00000000-0000-7000-8000-0000000000c1',
  };
  const product = { id: PRODUCT, object: 'product', name: 'The editing course', metadata };
  const missing = {
    status: 404,
    body: {
      error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such' },
    },
  };
  const input = { id: PRODUCT, name: 'The editing course', metadata };

  it("renames the offer's product when Stripe has it, by Troupe's own id", async () => {
    const { payments, calls } = stripeRecording({
      [`POST /v1/products/${PRODUCT}`]: { body: product },
    });

    await payments.saveProduct(input);

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST /v1/products/${PRODUCT}`,
    ]);
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({ name: 'The editing course' });
  });

  it("makes the product under Troupe's own id when Stripe has none", async () => {
    const { payments, calls } = stripeRecording({ 'POST /v1/products': { body: product } });

    await payments.saveProduct(input);

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST /v1/products/${PRODUCT}`,
      'POST /v1/products',
    ]);
    expect(Object.fromEntries(calls[1]?.form ?? [])).toEqual({
      id: PRODUCT,
      name: 'The editing course',
      'metadata[troupe_project_id]': metadata.troupe_project_id,
      'metadata[troupe_offer_id]': metadata.troupe_offer_id,
    });
  });

  it('renames the product another attempt made in between', async () => {
    let renames = 0;
    const { payments, calls } = stripeRecording({
      // Missing the first time, made by the time it is asked again.
      get [`POST /v1/products/${PRODUCT}`]() {
        renames += 1;
        return renames === 1 ? missing : { body: product };
      },
      'POST /v1/products': {
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            code: 'resource_already_exists',
            message: 'Product already exists.',
          },
        },
      },
    });

    await payments.saveProduct(input);

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST /v1/products/${PRODUCT}`,
      'POST /v1/products',
      `POST /v1/products/${PRODUCT}`,
    ]);
  });

  it("reports any other refusal to make the product as Stripe's failure", async () => {
    const { payments } = stripeRecording({
      'POST /v1/products': {
        status: 400,
        body: {
          error: { type: 'invalid_request_error', code: 'parameter_invalid', message: 'Bad.' },
        },
      },
    });

    const failure = await payments.saveProduct(input).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExternalService);
    expect(failure).toMatchObject({ code: 'stripe_failed', service: 'stripe' });
  });

  it('makes a price for what an offer charges, once per key', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/prices': {
        body: { id: 'price_1Course', object: 'price', unit_amount: 4_900, currency: 'usd' },
      },
    });

    const made = await payments.createPrice({
      productId: PRODUCT,
      currency: 'usd',
      amountCents: 4_900,
      metadata,
      idempotencyKey: 'offer:c1:price:usd:4900',
    });

    expect(made).toEqual({ id: 'price_1Course' });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('offer:c1:price:usd:4900');
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({
      product: PRODUCT,
      currency: 'usd',
      unit_amount: '4900',
      'metadata[troupe_project_id]': metadata.troupe_project_id,
      'metadata[troupe_offer_id]': metadata.troupe_offer_id,
    });
  });

  it("opens a Checkout that sells the offer's price, for a buyer Stripe asks for an email", async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/checkout/sessions': {
        body: {
          id: 'cs_test_sale',
          object: 'checkout.session',
          url: 'https://checkout.stripe.com/c/pay/cs_test_sale',
          expires_at: AT.getTime() / 1_000 + 3_600,
        },
      },
    });

    await payments.createPaymentCheckout({
      customerId: null,
      amountCents: 4_900,
      currency: 'usd',
      description: 'The editing course, from Night Market',
      priceId: 'price_1Course',
      successUrl: 'https://app.example.com/p/token?bought=c1',
      cancelUrl: 'https://app.example.com/p/token',
      expiresAt: seconds(3_600),
      metadata,
      paymentMetadata: { troupe_income_kind: 'sale' },
      idempotencyKey: 'sale:1:checkout',
    });

    const form = Object.fromEntries(calls[0]?.form ?? []);
    expect(form).not.toHaveProperty('customer');
    expect(Object.keys(form).filter((key) => key.includes('price_data'))).toEqual([]);
    expect(form).toMatchObject({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price]': 'price_1Course',
      'payment_intent_data[description]': 'The editing course, from Night Market',
      'payment_intent_data[metadata][troupe_income_kind]': 'sale',
    });
  });

  it('sells several of the price on its one line when the buyer buys several (#147)', async () => {
    const { payments, calls } = stripeRecording({
      'POST /v1/checkout/sessions': {
        body: {
          id: 'cs_test_seats',
          object: 'checkout.session',
          url: 'https://checkout.stripe.com/c/pay/cs_test_seats',
          expires_at: AT.getTime() / 1_000 + 3_600,
        },
      },
    });

    await payments.createPaymentCheckout({
      customerId: null,
      amountCents: 4_900,
      currency: 'cad',
      description: 'A seat at the table, from Six Kitchens, One Night',
      priceId: 'price_1Seat',
      quantity: 3,
      successUrl: 'https://app.example.com/p/token?bought=s1',
      cancelUrl: 'https://app.example.com/p/token',
      expiresAt: seconds(3_600),
      metadata: { ...metadata, troupe_purchase_id: 'p1' },
      paymentMetadata: { troupe_income_kind: 'sale' },
      idempotencyKey: 'purchase:p1:checkout',
    });

    const form = Object.fromEntries(calls[0]?.form ?? []);
    expect(Object.keys(form).filter((key) => key.startsWith('line_items[1]'))).toEqual([]);
    expect(form).toMatchObject({
      'line_items[0][quantity]': '3',
      'line_items[0][price]': 'price_1Seat',
      'metadata[troupe_purchase_id]': 'p1',
    });
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('purchase:p1:checkout');
  });
});
