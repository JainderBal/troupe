import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_SECRET_KEY } from '../testing/stripe.js';
import { StripePayments } from './stripe.js';

/**
 * Stripe's own mock of its API, answering from its OpenAPI description: it checks that the
 * adapter's calls are ones Stripe takes, and that the adapter reads Stripe's answers. Pinned,
 * like the SDK, so an update is a change someone reviews.
 */
const STRIPE_MOCK_IMAGE = 'stripe/stripe-mock:v0.207.0';
const STRIPE_MOCK_PORT = 12111;

let mock: StartedTestContainer | undefined;
let payments: StripePayments;

beforeAll(async () => {
  mock = await new GenericContainer(STRIPE_MOCK_IMAGE)
    .withExposedPorts(STRIPE_MOCK_PORT)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
  payments = new StripePayments({
    secretKey: TEST_SECRET_KEY,
    address: {
      host: mock.getHost(),
      port: mock.getMappedPort(STRIPE_MOCK_PORT),
      protocol: 'http',
    },
  });
});

afterAll(async () => {
  await mock?.stop();
});

describe('StripePayments against stripe-mock', () => {
  it("reads back an event on Troupe's own account", async () => {
    const event = await payments.retrieveEvent('evt_1Q2w3E4r5T6y7U8i', null);

    expect(event?.id).toMatch(/^evt_/);
    expect(event?.type).toMatch(/^[a-z0-9_]+(\.[a-z0-9_]+)+$/);
    expect(event?.livemode).toBe(false);
    expect(event?.createdAt).toBeInstanceOf(Date);
    expect(event?.payload).toMatchObject({ object: 'event' });
    expect(typeof (event?.payload.data as { object?: unknown } | undefined)?.object).toBe('object');
  });

  it("reads back an event on a member's connected account", async () => {
    const event = await payments.retrieveEvent('evt_1Q2w3E4r5T6y7U8i', 'acct_1Ada');

    expect(event?.id).toMatch(/^evt_/);
  });
});
