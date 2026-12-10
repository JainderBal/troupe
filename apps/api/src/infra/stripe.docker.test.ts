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

describe('StripePayments against stripe-mock: backers (#97)', () => {
  const metadata = { troupe_project_id: '00000000-0000-7000-8000-0000000000d1' };

  it("makes a backer's customer, and opens a setup-mode Checkout for it", async () => {
    const customer = await payments.createCustomer({
      email: 'fan@example.com',
      metadata,
      idempotencyKey: 'pledge:customer:stripe-mock',
    });
    const checkout = await payments.createSetupCheckout({
      customerId: customer.id,
      currency: 'usd',
      successUrl: 'https://app.example.com/p/token?pledged=1',
      cancelUrl: 'https://app.example.com/p/token',
      expiresAt: new Date(Date.now() + 31 * 60_000),
      metadata,
      idempotencyKey: 'pledge:checkout:stripe-mock',
    });

    expect(customer.id).toMatch(/^cus_/);
    expect(checkout.id).toMatch(/^cs_/);
    expect(new URL(checkout.url).protocol).toBe('https:');
    expect(checkout.expiresAt).toBeInstanceOf(Date);
  });

  it('reads a Checkout back, with its SetupIntent', async () => {
    const checkout = await payments.retrieveSetupCheckout('cs_test_1Q2w3E4r5T6y7U8i');

    expect(checkout?.id).toMatch(/^cs_/);
    expect(typeof checkout?.status).toBe('string');
    expect(checkout?.metadata).toBeTypeOf('object');
    expect(checkout?.setupIntentId ?? null).toSatisfy(
      (id: string | null) => id === null || id.startsWith('seti_'),
    );
  });

  it('takes a saved card off its customer', async () => {
    await expect(payments.detachPaymentMethod('pm_1Q2w3E4r5T6y7U8i')).resolves.toBeUndefined();
  });
});

describe('StripePayments against stripe-mock: charges (#98)', () => {
  const tag = {
    troupe_project_id: '00000000-0000-7000-8000-0000000000d1',
    troupe_income_kind: 'pledge',
    troupe_source_key: 'backing',
    troupe_origin_id: '00000000-0000-7000-8000-0000000000e1',
  };

  it("makes a pledge's payment with its saved card, and confirms it off session", async () => {
    const made = await payments.createOffSessionPayment({
      customerId: 'cus_1Q2w3E4r5T6y7U8i',
      paymentMethodId: 'pm_1Q2w3E4r5T6y7U8i',
      amountCents: 3_000,
      currency: 'usd',
      description: 'Your pledge to Night Market',
      metadata: tag,
      idempotencyKey: 'pledge:payment:stripe-mock',
    });
    const outcome = await payments.confirmOffSessionPayment(made.id, 'pledge:confirm:stripe-mock');

    expect(made.id).toMatch(/^pi_/);
    expect(['succeeded', 'processing', 'failed']).toContain(outcome.status);
  });

  it('opens a payment-mode Checkout, reads it back, and expires it', async () => {
    const checkout = await payments.createPaymentCheckout({
      customerId: 'cus_1Q2w3E4r5T6y7U8i',
      amountCents: 3_000,
      currency: 'usd',
      description: 'Your pledge to Night Market',
      successUrl: 'https://app.example.com/pledges?paid=1',
      cancelUrl: 'https://app.example.com/pledges',
      expiresAt: new Date(Date.now() + 23 * 60 * 60_000),
      metadata: { troupe_pledge_id: tag.troupe_origin_id },
      paymentMetadata: tag,
      idempotencyKey: 'pledge:pay:stripe-mock',
    });
    const read = await payments.retrievePaymentCheckout(checkout.id);
    const ended = await payments.expireCheckoutSession(checkout.id);

    expect(checkout.id).toMatch(/^cs_/);
    expect(new URL(checkout.url).protocol).toBe('https:');
    expect(read?.id).toMatch(/^cs_/);
    expect(typeof read?.paymentStatus).toBe('string');
    expect(typeof ended).toBe('string');
  });

  it('cancels a payment it never confirmed (#99)', async () => {
    const made = await payments.createOffSessionPayment({
      customerId: 'cus_1Q2w3E4r5T6y7U8i',
      paymentMethodId: 'pm_1Q2w3E4r5T6y7U8i',
      amountCents: 3_000,
      currency: 'usd',
      description: 'Your pledge to Night Market',
      metadata: tag,
      idempotencyKey: 'pledge:payment:stripe-mock:cancel',
    });

    expect(typeof (await payments.cancelPayment(made.id, 'pledge:cancel:stripe-mock'))).toBe(
      'string',
    );
  });

  it('refunds part of a payment', async () => {
    const refund = await payments.refundPayment({
      paymentIntentId: 'pi_1Q2w3E4r5T6y7U8i',
      amountCents: 2_883,
      metadata: { troupe_pledge_id: tag.troupe_origin_id },
      idempotencyKey: 'pledge:refund:stripe-mock',
    });

    expect(refund.id).toMatch(/^re_/);
    expect(typeof refund.amountCents).toBe('number');
  });
});

describe('StripePayments against stripe-mock: transfers (#44)', () => {
  const group = 'cost_00000000-0000-7000-8000-000000000003';

  it("sends a share's money from its charge to a connected account, and lists a cost's transfers", async () => {
    const made = await payments.createTransfer({
      destination: 'acct_1Grace',
      amountCents: 9_680,
      currency: 'usd',
      sourceChargeId: 'ch_1Q2w3E4r5T6y7U8i',
      group,
      metadata: { troupe_contribution_id: '00000000-0000-7000-8000-000000000004' },
      idempotencyKey: 'contribution:stripe-mock:release',
    });

    expect(made.id).toMatch(/^tr_/);
    expect(made.balanceTransactionId).toMatch(/^txn_/);
    expect(Number.isSafeInteger(made.amountCents)).toBe(true);
    expect(made.createdAt).toBeInstanceOf(Date);
    const listed = await payments.listTransfers(group);
    expect(listed.length).toBeGreaterThan(0);
    for (const transfer of listed) expect(transfer.balanceTransactionId).toMatch(/^txn_/);
  });
});

describe('StripePayments against stripe-mock: payout transfers (#40)', () => {
  it("sends a member's cut from Troupe's own balance, reads it back, and takes part of it back", async () => {
    const made = await payments.createTransfer({
      destination: 'acct_1Grace',
      amountCents: 5_000,
      currency: 'usd',
      group: 'payout_00000000-0000-7000-8000-000000000002',
      metadata: { troupe_transfer_id: '00000000-0000-7000-8000-000000000003' },
      idempotencyKey: 'transfer:stripe-mock:5000',
    });
    expect(made.id).toMatch(/^tr_/);
    expect(Number.isSafeInteger(made.amountReversedCents)).toBe(true);
    expect(Array.isArray(made.reversals)).toBe(true);

    const read = await payments.retrieveTransfer(made.id);
    expect(read?.id).toMatch(/^tr_/);
    expect(read?.balanceTransactionId).toMatch(/^txn_/);
    for (const reversal of read?.reversals ?? []) expect(reversal.id).toMatch(/^trr_/);

    const back = await payments.reverseTransfer({
      transferId: made.id,
      amountCents: 2_500,
      metadata: { troupe_reversal_id: '00000000-0000-7000-8000-000000000009' },
      idempotencyKey: 'reversal:stripe-mock',
    });
    expect(back?.id).toMatch(/^trr_/);
    expect(Number.isSafeInteger(back?.amountCents)).toBe(true);
    expect(back?.createdAt).toBeInstanceOf(Date);
  });
});

describe('StripePayments against stripe-mock: offers (#38)', () => {
  const metadata = {
    troupe_project_id: '00000000-0000-7000-8000-0000000000d1',
    troupe_offer_id: '00000000-0000-7000-8000-0000000000c1',
  };

  it("saves an offer's product under Troupe's own id, and makes its price", async () => {
    await payments.saveProduct({
      id: `troupe_offer_${metadata.troupe_offer_id}`,
      name: 'The editing course',
      metadata,
    });
    const price = await payments.createPrice({
      productId: `troupe_offer_${metadata.troupe_offer_id}`,
      currency: 'usd',
      amountCents: 4_900,
      metadata,
      idempotencyKey: 'offer:stripe-mock:price:usd:4900',
    });

    expect(price.id).toMatch(/^price_/);
  });

  it("opens a Checkout that sells an offer's price to a buyer without a customer", async () => {
    const checkout = await payments.createPaymentCheckout({
      customerId: null,
      amountCents: 4_900,
      currency: 'usd',
      description: 'The editing course, from Night Market',
      priceId: 'price_1Q2w3E4r5T6y7U8i',
      successUrl: 'https://app.example.com/p/token?bought=1',
      cancelUrl: 'https://app.example.com/p/token',
      expiresAt: new Date(Date.now() + 60 * 60_000),
      metadata,
      paymentMetadata: {
        troupe_project_id: metadata.troupe_project_id,
        troupe_income_kind: 'sale',
        troupe_source_key: 'sales',
        troupe_origin_id: metadata.troupe_offer_id,
      },
      idempotencyKey: 'sale:stripe-mock:checkout',
    });

    expect(checkout.id).toMatch(/^cs_/);
  });
});
