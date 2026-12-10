import { describe, expect, it } from 'vitest';
import { publicScene as scene } from '../testing/public-scene.js';

/**
 * Public responses (#57, after #92's rule): whatever anyone with a link is answered holds nothing
 * from the private workspace. No plan, nobody's email or id, no project or membership id, no ref
 * code, nothing Stripe keeps but the Checkout page the caller is sent to.
 */

/** Fields no public response has, at any depth. */
const PRIVATE_KEYS = [
  'email',
  'userId',
  'projectId',
  'membershipId',
  'plan',
  'refCode',
  'customerId',
  'paymentMethodId',
  'setupIntentId',
  'paymentIntentId',
  'stripeAccountId',
  'createdBy',
] as const;

/** Stripe's own ids, as the fake Stripe makes them: customers, cards, payments, accounts. */
const STRIPE_ID = /\b(?:cus|pm|seti|pi|ch|re|txn|du|acct)_test/;

/** An id no offer has. */
const NO_OFFER = '00000000-0000-7000-8000-00000000abcd';

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

describe('public responses', () => {
  it('hold nothing from the private workspace, answered or refused', async () => {
    const { anyone, secrets, pageToken, pledgeToken, inviteToken, saleToken, offerId, ref } =
      await scene();
    expect(secrets.filter((secret) => secret.includes('@'))).toHaveLength(2);
    const page = `/api/v1/public/pages/${pageToken}`;
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/v1/meta'],
      ['POST', '/api/v1/public/invitations/preview', { token: inviteToken }],
      ['GET', `${page}?ref=${ref}`],
      ['POST', `${page}/pledges`, { email: 'second@example.com', amountCents: 3_000, ref }],
      ['POST', '/api/v1/public/pledges/preview', { token: pledgeToken }],
      // Its charge never failed: there is nothing to pay.
      ['POST', '/api/v1/public/pledges/pay', { token: pledgeToken }],
      ['POST', '/api/v1/public/pledges/cancel', { token: pledgeToken }],
      ['GET', `/api/v1/public/pages/${saleToken}`],
      ['POST', `/api/v1/public/pages/${saleToken}/checkout`, { offerId }],
      // Refused: unknown links and tokens, and what the page doesn't sell.
      ['GET', `/api/v1/public/pages/${'x'.repeat(22)}`],
      ['POST', `/api/v1/public/pages/${saleToken}/checkout`, { offerId: NO_OFFER }],
      ['POST', '/api/v1/public/pledges/preview', { token: 'y'.repeat(43) }],
      ['POST', '/api/v1/public/invitations/preview', { token: 'z'.repeat(43) }],
    ];

    const statuses: number[] = [];
    for (const [method, path, body] of calls) {
      const response = await anyone(method, path, body);
      statuses.push(response.status);
      const text = await response.text();
      const where = `${method} ${path}`;
      expect(
        keysOf(JSON.parse(text)).filter((key) => PRIVATE_KEYS.includes(key as never)),
        where,
      ).toEqual([]);
      expect(
        secrets.filter((secret) => text.includes(secret)),
        where,
      ).toEqual([]);
      expect(text, where).not.toMatch(STRIPE_ID);
    }
    // Each was answered as it would be for anyone, so the checks above saw real bodies.
    expect(statuses).toEqual([200, 200, 200, 201, 200, 409, 200, 200, 201, 404, 404, 404, 404]);
  });

  it('would catch them: the same checks flag what the project shows its own members', async () => {
    const { inside, secrets, backedId } = await scene();

    for (const path of [`/api/v1/projects/${backedId}`, `/api/v1/projects/${backedId}/members`]) {
      const response = await inside('ada', path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(keysOf(JSON.parse(text)).some((key) => PRIVATE_KEYS.includes(key as never))).toBe(
        true,
      );
      expect(secrets.some((secret) => text.includes(secret))).toBe(true);
    }
  });
});
