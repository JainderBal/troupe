import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ExternalService } from '../../domain/errors.js';
import { createTestApp, type TestAppOptions } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { NEW_ACCOUNT_REQUIREMENTS } from '../../testing/payments.js';
import type { Problem } from '../problem.js';

const BASE = '/api/v1/me/payout-account';

function setup(options: TestAppOptions = {}) {
  const { app, projects, clock } = createTestApp(options);
  const call = (
    method: string,
    path: string,
    name: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, projects, clock };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('payout account routes', () => {
  it('set up, read and read again your payout account, showing no id of Stripe', async () => {
    const { call, projects, clock } = setup();
    expect((await problemOf(await call('GET', BASE, 'ada'), 404)).code).toBe(
      'payout_account_not_found',
    );
    const at = clock.now().toISOString();

    const created = await call('POST', BASE, 'ada', { country: 'ca' });
    expect(created.status).toBe(201);
    const account = (await created.json()) as Record<string, unknown>;
    expect(account).toEqual({
      country: 'CA',
      status: 'onboarding',
      transfersActive: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      requirementsDue: [...NEW_ACCOUNT_REQUIREMENTS].sort(),
      disabledReason: 'requirements.past_due',
      createdAt: at,
      updatedAt: at,
    });

    const again = await call('POST', BASE, 'ada', { country: 'US' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(account);
    expect(await (await call('GET', BASE, 'ada')).json()).toEqual(account);
    // Grace has none of her own.
    expect((await call('GET', BASE, 'grace')).status).toBe(404);

    projects.payments!.completeOnboarding('acct_test1');
    clock.advance({ minutes: 5 });
    const refreshed = await call('POST', `${BASE}/refresh`, 'ada');
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({
      status: 'enabled',
      transfersActive: true,
      requirementsDue: [],
      updatedAt: clock.now().toISOString(),
    });
  });

  it('make links that are never kept, by a cache or by a replay', async () => {
    const { call, projects } = setup();
    await call('POST', BASE, 'ada', { country: 'CA' });
    const key = { 'Idempotency-Key': randomUUID() };

    const onboarding = await call('POST', `${BASE}/onboarding-link`, 'ada', undefined, key);
    expect(onboarding.status).toBe(201);
    expect(onboarding.headers.get('cache-control')).toBe('no-store');
    expect(await onboarding.json()).toEqual({
      url: `https://connect.stripe.test/setup/acct_test1?back=${encodeURIComponent('https://app.troupe.test/settings/payouts')}`,
      expiresAt: projects.payments!.linksExpireAt.toISOString(),
    });
    const retry = await call('POST', `${BASE}/onboarding-link`, 'ada', undefined, key);
    expect((await problemOf(retry, 409)).code).toBe('idempotency_response_not_kept');

    const early = await call('POST', `${BASE}/dashboard-link`, 'ada');
    expect((await problemOf(early, 409)).code).toBe('payout_account_not_enabled');
    projects.payments!.completeOnboarding('acct_test1');
    await call('POST', `${BASE}/refresh`, 'ada');
    const dashboard = await call('POST', `${BASE}/dashboard-link`, 'ada');
    expect(dashboard.status).toBe(201);
    expect(dashboard.headers.get('cache-control')).toBe('no-store');
    expect(await dashboard.json()).toEqual({
      url: `https://connect.stripe.test/express/acct_test1?refresh=${encodeURIComponent('https://app.troupe.test/settings/payouts?link=expired')}`,
      expiresAt: projects.payments!.linksExpireAt.toISOString(),
    });
  });

  it('read what your payout account holds, never kept by a cache (#149)', async () => {
    const { call, projects, clock } = setup();
    const balance = `${BASE}/balance`;
    expect((await problemOf(await call('GET', balance, 'ada'), 404)).code).toBe(
      'payout_account_not_found',
    );
    await call('POST', BASE, 'ada', { country: 'CA' });
    const stripe = projects.payments!;
    stripe.completeOnboarding('acct_test1');
    await call('POST', `${BASE}/refresh`, 'ada');
    await stripe.createTransfer({
      destination: 'acct_test1',
      amountCents: 64_000,
      currency: 'cad',
      group: 'payout_1',
      metadata: {},
      idempotencyKey: 'transfer-1',
    });
    const arrives = new Date(clock.now().getTime() + 2 * 86_400_000);
    stripe.payOutToBank('acct_test1', {
      amountCents: 20_000,
      currency: 'cad',
      status: 'in_transit',
      arrivalDate: arrives,
      createdAt: clock.now(),
    });

    const read = await call('GET', balance, 'ada');

    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(await read.json()).toEqual({
      available: [{ currency: 'cad', amountCents: 44_000 }],
      pending: [],
      bankPayouts: [
        {
          amountCents: 20_000,
          currency: 'cad',
          status: 'in_transit',
          arrivalDate: arrives.toISOString(),
          createdAt: clock.now().toISOString(),
        },
      ],
    });
    // Another person's account is theirs alone: Grace has none of her own.
    expect((await problemOf(await call('GET', balance, 'grace'), 404)).code).toBe(
      'payout_account_not_found',
    );
    stripe.failing = new ExternalService(
      'stripe',
      'stripe_failed',
      'Stripe failed: StripeConnectionError.',
    );
    expect((await problemOf(await call('GET', balance, 'ada'), 502)).code).toBe('stripe_failed');
  });

  it("refuse a country that isn't one, or one Troupe can't pay", async () => {
    const { call, projects } = setup();
    // Stripe can transfer there, but won't make an account there that only receives.
    projects.payments!.refusedCountries.add('GB');

    expect((await problemOf(await call('POST', BASE, 'ada', {}), 400)).code).toBe(
      'invalid_request',
    );
    expect(
      (await problemOf(await call('POST', BASE, 'ada', { country: 'Canada' }), 422)).code,
    ).toBe('invalid_country');
    for (const country of ['JP', 'GB']) {
      const unsupported = await problemOf(await call('POST', BASE, 'ada', { country }), 422);
      expect(unsupported).toMatchObject({
        code: 'country_unsupported',
        errors: [expect.objectContaining({ path: 'country' })],
      });
    }
    expect((await call('GET', BASE, 'ada')).status).toBe(404);
  });

  it('answer that payments are off without a Stripe key, and need an account for links', async () => {
    const off = setup({ projects: { payments: null } });
    expect(
      (await problemOf(await off.call('POST', BASE, 'ada', { country: 'CA' }), 409)).code,
    ).toBe('stripe_off');

    const { call } = setup();
    for (const link of ['onboarding-link', 'dashboard-link', 'refresh']) {
      expect((await problemOf(await call('POST', `${BASE}/${link}`, 'ada'), 404)).code).toBe(
        'payout_account_not_found',
      );
    }
  });
});
