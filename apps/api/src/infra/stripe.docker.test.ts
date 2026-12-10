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

  it('reads a payment, expanding its latest charge', async () => {
    const payment = await payments.retrievePayment('pi_1Q2w3E4r5T6y7U8i');

    expect(payment?.id).toMatch(/^pi_/);
    expect(typeof payment?.status).toBe('string');
    expect(Number.isSafeInteger(payment?.amountCents)).toBe(true);
    expect(payment?.createdAt).toBeInstanceOf(Date);
    expect(payment?.metadata).toBeTypeOf('object');
  });

  it('reads a charge with its balance transaction, refunds and disputes', async () => {
    const charge = await payments.retrieveCharge('ch_1Q2w3E4r5T6y7U8i');

    expect(charge?.id).toMatch(/^ch_/);
    expect(charge?.createdAt).toBeInstanceOf(Date);
    expect(charge?.balance?.id ?? null).toSatisfy(
      (id: string | null) => id === null || id.startsWith('txn_'),
    );
    for (const refund of charge?.refunds ?? []) expect(refund.id).toMatch(/^re_/);
    for (const dispute of charge?.disputes ?? []) expect(typeof dispute.status).toBe('string');
  });

  it('lists payments created since a time, with their latest charges', async () => {
    const list = await payments.listPayments(new Date('2026-12-06T10:00:00.000Z'), 10);

    expect(list.payments.length).toBeGreaterThan(0);
    expect(list.payments.every(({ id }) => id.startsWith('pi_'))).toBe(true);
  });
});

describe('StripePayments against stripe-mock: connected accounts', () => {
  const ada = '00000000-0000-7000-8000-000000000001';
  const settings = 'https://app.example.com/settings/payouts';

  it("reads where Troupe's account can send money", async () => {
    const platform = await payments.platformAccount();

    expect(platform.country).toMatch(/^[A-Z]{2}$/);
    expect(platform.transferCountries).toContain(platform.country);
    expect(platform.transferCountries.every((code) => /^[A-Z]{2}$/.test(code))).toBe(true);
  });

  it.each([true, false])(
    "makes a member's account Stripe takes, abroad: %s",
    async (crossBorder) => {
      const account = await payments.createConnectedAccount({
        country: crossBorder ? 'CA' : 'US',
        email: 'ada@example.com',
        userId: ada,
        crossBorder,
        idempotencyKey: `payout-account:${ada}:${String(crossBorder)}`,
      });

      expect(account.id).toMatch(/^acct_/);
      expect(account.country).toMatch(/^[A-Za-z]{2}$/);
      expect(Array.isArray(account.requirementsDue)).toBe(true);
    },
  );

  it('reads a connected account', async () => {
    const account = await payments.retrieveConnectedAccount('acct_1Ada');

    expect(account?.id).toMatch(/^acct_/);
    expect(typeof account?.detailsSubmitted).toBe('boolean');
  });

  it('makes onboarding and dashboard links', async () => {
    const onboarding = await payments.createOnboardingLink('acct_1Ada', {
      returnUrl: settings,
      refreshUrl: `${settings}?link=expired`,
    });
    const dashboard = await payments.createDashboardLink('acct_1Ada');

    expect(new URL(onboarding.url).protocol).toBe('https:');
    expect(onboarding.expiresAt).toBeInstanceOf(Date);
    expect(new URL(dashboard.url).protocol).toBe('https:');
    expect(dashboard.expiresAt).toBeNull();
  });
});
