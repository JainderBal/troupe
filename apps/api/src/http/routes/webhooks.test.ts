import { describe, expect, it } from 'vitest';
import { ClerkWebhookReceiver } from '../../infra/clerk-webhooks.js';
import {
  CLERK_UPDATED_AT,
  clerkEvent,
  clerkUser,
  type SignedWebhook,
  signedWebhook,
  webhookSecret,
} from '../../testing/clerk.js';
import { FixedClock } from '../../testing/fixed-clock.js';
import { createTestApp } from '../../testing/http.js';
import { createMemoryIdentity, StubIdentityProvider } from '../../testing/identity.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { paymentEvent } from '../../testing/payments.js';
import { SequentialIds } from '../../testing/sequential-ids.js';
import {
  createMemoryStripeEvents,
  stripeEventBody,
  stripeSigned,
  TEST_WEBHOOK_SECRETS,
} from '../../testing/stripe.js';
import type { PaymentEndpoint } from '../../ports/payments.js';
import type { Problem } from '../problem.js';

const secret = webhookSecret();
/** Clerk's user payloads run to a few kilobytes: more than the test app's default limit. */
const settings = { bodyLimitBytes: 64 * 1_024 };

function setup() {
  const provider = new StubIdentityProvider();
  const memory = createMemoryIdentity({
    clock: new FixedClock('2026-02-01T10:00:00.000Z'),
    ids: new SequentialIds(),
    logger: new MemoryLogger(),
    provider,
    webhooks: new ClerkWebhookReceiver({ signingSecret: secret }),
  });
  const { app } = createTestApp({
    identity: memory,
    settings,
  });
  const post = (webhook: SignedWebhook) =>
    app.request('/api/webhooks/clerk', {
      method: 'POST',
      headers: webhook.headers,
      body: webhook.body,
    });
  /** GET /api/v1/me as the Clerk user `clerkUserId`. */
  const me = async (clerkUserId: string) => {
    provider.verification = { ok: true, externalUserId: clerkUserId };
    return app.request('/api/v1/me');
  };
  return { app, post, me, ...memory };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('POST /api/webhooks/clerk', () => {
  it('applies a signed profile change, checked against the exact bytes sent', async () => {
    const { post, me } = setup();
    const payload = clerkEvent('user.updated', clerkUser('user_ada'));
    // Spacing a parser would drop: the signature must be checked before any parsing.
    const body = JSON.stringify(payload, null, 2);

    const response = await post(signedWebhook(secret, payload, { body }));

    expect(response.status).toBe(204);
    const profile = await me('user_ada');
    expect(await profile.json()).toMatchObject({
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      avatarUrl: 'https://img.clerk.test/ada.png',
    });
  });

  it('refuses a forged webhook with 400 and changes nothing', async () => {
    const { post, users } = setup();
    const forged = signedWebhook(
      webhookSecret(),
      clerkEvent('user.updated', clerkUser('user_ada')),
    );

    const response = await post(forged);

    expect(response.status).toBe(400);
    expect(await problemOf(response)).toMatchObject({
      code: 'webhook_signature_invalid',
      status: 400,
    });
    expect(await users.getByClerkUserId('user_ada')).toBeNull();
  });

  it('refuses a signed webhook it cannot read with 400', async () => {
    const { post } = setup();
    const response = await post(signedWebhook(secret, clerkEvent('user.updated', { id: '' })));
    expect(response.status).toBe(400);
    expect((await problemOf(response)).code).toBe('webhook_payload_invalid');
  });

  it('answers 204 to a repeated delivery and applies it once', async () => {
    const { post, users } = setup();
    const webhook = signedWebhook(secret, clerkEvent('user.created', clerkUser('user_ada')));

    expect((await post(webhook)).status).toBe(204);
    expect((await post(webhook)).status).toBe(204);
    expect((await users.getByClerkUserId('user_ada'))?.version).toBe(1);
  });

  it('answers 204 to events Troupe does not use', async () => {
    const { post } = setup();
    const response = await post(signedWebhook(secret, clerkEvent('email.created', { id: 'e' })));
    expect(response.status).toBe(204);
  });

  it('signs a deleted user out for good', async () => {
    const { post, me } = setup();
    await post(signedWebhook(secret, clerkEvent('user.created', clerkUser('user_ada'))));
    expect((await me('user_ada')).status).toBe(200);

    const deleted = clerkEvent('user.deleted', { id: 'user_ada', object: 'user', deleted: true });
    expect((await post(signedWebhook(secret, deleted))).status).toBe(204);

    const response = await me('user_ada');
    expect(response.status).toBe(401);
    expect((await problemOf(response)).code).toBe('account_deleted');
    const late = clerkUser('user_ada', { updated_at: CLERK_UPDATED_AT + 60_000 });
    expect((await post(signedWebhook(secret, clerkEvent('user.updated', late)))).status).toBe(204);
    expect((await me('user_ada')).status).toBe(401);
  });

  it('refuses every delivery when no signing secret is configured', async () => {
    const { app } = createTestApp({ settings });
    const webhook = signedWebhook(secret, clerkEvent('user.created', clerkUser('user_ada')));
    const response = await app.request('/api/webhooks/clerk', {
      method: 'POST',
      headers: webhook.headers,
      body: webhook.body,
    });
    expect(response.status).toBe(400);
  });
});

describe('POST /api/webhooks/stripe and /api/webhooks/stripe/connect', () => {
  const paths: Readonly<Record<PaymentEndpoint, string>> = {
    platform: '/api/webhooks/stripe',
    connect: '/api/webhooks/stripe/connect',
  };

  function setupStripe(options: Parameters<typeof createTestApp>[0] = {}) {
    const test = createTestApp(options);
    const { app, clock } = test;
    const post = (
      endpoint: PaymentEndpoint,
      body: string,
      { secret = TEST_WEBHOOK_SECRETS[endpoint], signed = true } = {},
    ) =>
      app.request(paths[endpoint], {
        method: 'POST',
        headers: signed
          ? stripeSigned(body, { at: clock.now(), secret })
          : { 'Content-Type': 'application/json' },
        body,
      });
    return { ...test, post };
  }

  it('stores a signed event, checked against the exact bytes sent, and answers 204', async () => {
    const { post, stripe } = setupStripe();
    const event = paymentEvent();
    // Spacing a parser would drop: the signature must be checked before any parsing.
    const body = JSON.stringify(event.payload, null, 2);

    const response = await post('platform', body);

    expect(response.status).toBe(204);
    expect(await stripe.stripeEvents.get(event.id)).toMatchObject({
      endpoint: 'platform',
      status: 'pending',
    });
    // Answered before any handling: the job has not run.
    expect(stripe.jobs.jobs).toMatchObject([{ name: 'stripe.event', state: 'created' }]);
  });

  it("stores a connected account's event from the Connect endpoint", async () => {
    const { post, stripe } = setupStripe();
    const event = paymentEvent({ type: 'account.updated', account: 'acct_1Ada' });

    expect((await post('connect', stripeEventBody(event))).status).toBe(204);

    expect(await stripe.stripeEvents.get(event.id)).toMatchObject({
      endpoint: 'connect',
      account: 'acct_1Ada',
    });
  });

  it('answers 204 to a repeated delivery, and stores the event once', async () => {
    const { post, stripe, clock } = setupStripe();
    const body = stripeEventBody(paymentEvent());

    expect((await post('platform', body)).status).toBe(204);
    clock.advance({ minutes: 1 });
    expect((await post('platform', body)).status).toBe(204);

    expect(stripe.jobs.jobs).toHaveLength(1);
  });

  it('refuses a forged delivery with 400, and stores nothing', async () => {
    const { post, stripe } = setupStripe();
    const body = stripeEventBody(paymentEvent());

    const responses = [
      await post('platform', body, { signed: false }),
      await post('platform', body, { secret: TEST_WEBHOOK_SECRETS.connect }),
    ];

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect(await problemOf(response)).toMatchObject({
        code: 'webhook_signature_invalid',
        detail: 'The webhook signature is missing, does not match, or is too old.',
      });
    }
    expect(stripe.jobs.jobs).toEqual([]);
  });

  it('refuses with 400 a signed delivery it cannot read, or one sent to the wrong endpoint', async () => {
    const { post, stripe } = setupStripe();

    const responses = [
      await post('platform', '{"id": "evt_test_1"'),
      // A platform event, at the Connect endpoint.
      await post('connect', stripeEventBody(paymentEvent())),
    ];

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect((await problemOf(response)).code).toBe('webhook_payload_invalid');
    }
    expect(await stripe.stripeEvents.get('evt_test_1')).toBeNull();
  });

  it('refuses a live-mode event with 400, and stores nothing', async () => {
    const { post, stripe } = setupStripe();
    const event = paymentEvent({ livemode: true });

    const response = await post('platform', stripeEventBody(event));

    expect(response.status).toBe(400);
    expect(await problemOf(response)).toMatchObject({
      code: 'webhook_livemode_refused',
      detail: 'The event is from live mode, and Troupe runs in Stripe test mode only.',
    });
    expect(await stripe.stripeEvents.get(event.id)).toBeNull();
  });

  it('refuses every delivery when the endpoints have no signing secrets', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const stripe = createMemoryStripeEvents({
      clock,
      ids: new SequentialIds(),
      logger: new MemoryLogger(),
      secrets: { platform: null, connect: null },
    });
    const { post } = setupStripe({ stripe });
    const event = paymentEvent({ account: 'acct_1Ada' });

    expect((await post('platform', stripeEventBody(paymentEvent()))).status).toBe(400);
    expect((await post('connect', stripeEventBody(event))).status).toBe(400);
    expect(stripe.jobs.jobs).toEqual([]);
  });
});
