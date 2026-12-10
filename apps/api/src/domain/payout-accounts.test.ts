import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import {
  type ConnectedAccountState,
  isPaidLine,
  parseCountry,
  payeesOf,
  payoutAccountChanged,
  payoutAccountFrom,
  payoutStatusOf,
  readyToBePaid,
} from './payout-accounts.js';
import type { SplitLine } from './terms.js';

const at = new Date('2026-12-10T10:00:00.000Z');
const later = new Date('2026-12-10T11:00:00.000Z');
const ada = '00000000-0000-7000-8000-000000000001';

/** A new account, as Stripe makes it: nothing given yet. */
function state(changes: Partial<ConnectedAccountState> = {}): ConnectedAccountState {
  return {
    id: 'acct_1Ada',
    country: 'ca',
    transfers: 'inactive',
    payoutsEnabled: false,
    detailsSubmitted: false,
    requirementsDue: ['tos_acceptance.date', 'external_account', 'business_type'],
    disabledReason: 'requirements.past_due',
    ...changes,
  };
}

describe('payoutStatusOf', () => {
  it.each([
    // Nothing given yet, or Stripe says nothing of transfers.
    ['inactive', false, 'requirements.past_due', 'onboarding'],
    [null, false, null, 'onboarding'],
    // Given, but Stripe wants more, is checking it, or is looking into it.
    ['inactive', true, 'requirements.past_due', 'restricted'],
    ['pending', true, 'requirements.pending_verification', 'restricted'],
    ['inactive', true, 'under_review', 'restricted'],
    ['inactive', true, 'listed', 'restricted'],
    // Troupe can send money to it.
    ['active', true, null, 'enabled'],
    // Rejected, or paused by the platform: nothing can be sent, whatever else it says.
    ['active', true, 'rejected.fraud', 'disabled'],
    ['inactive', true, 'rejected.terms_of_service', 'disabled'],
    ['inactive', false, 'platform_paused', 'disabled'],
  ] as const)(
    'transfers %s, details submitted %s, disabled for %s: %s',
    (transfers, detailsSubmitted, disabledReason, status) => {
      expect(payoutStatusOf({ transfers, detailsSubmitted, disabledReason })).toBe(status);
    },
  );
});

describe('payoutAccountFrom', () => {
  it("reads a new account: its country uppercase, what's due sorted, made now", () => {
    expect(payoutAccountFrom(ada, state({ requirementsDue: ['b', 'a', 'b'] }), at)).toEqual({
      userId: ada,
      stripeAccountId: 'acct_1Ada',
      country: 'CA',
      status: 'onboarding',
      transfersActive: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      requirementsDue: ['a', 'b'],
      disabledReason: 'requirements.past_due',
      createdAt: at,
      updatedAt: at,
    });
  });

  it('keeps when Troupe first had the account', () => {
    const first = payoutAccountFrom(ada, state(), at);
    const enabled = state({
      transfers: 'active',
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
      disabledReason: null,
    });

    expect(payoutAccountFrom(ada, enabled, later, first)).toMatchObject({
      status: 'enabled',
      transfersActive: true,
      createdAt: at,
      updatedAt: later,
    });
  });
});

describe('payoutAccountChanged', () => {
  const first = payoutAccountFrom(ada, state(), at);

  it('is false when Stripe says the same again, in any order', () => {
    const again = state({
      requirementsDue: ['external_account', 'business_type', 'tos_acceptance.date'],
    });
    expect(payoutAccountChanged(first, payoutAccountFrom(ada, again, later, first))).toBe(false);
  });

  it.each([
    { transfers: 'active' },
    { payoutsEnabled: true },
    { detailsSubmitted: true },
    { requirementsDue: ['external_account'] },
    { disabledReason: 'requirements.pending_verification' },
  ])('is true when Stripe says something new: %o', (changes) => {
    const next = payoutAccountFrom(ada, state(changes), later, first);
    expect(payoutAccountChanged(first, next)).toBe(true);
  });

  it('is true when only the status changes', () => {
    const next = { ...first, status: 'restricted' as const };
    expect(payoutAccountChanged(first, next)).toBe(true);
  });

  const states = fc.record({
    id: fc.constant('acct_1Ada'),
    country: fc.constantFrom('ca', 'US', 'gb'),
    transfers: fc.constantFrom(null, 'active', 'inactive', 'pending'),
    payoutsEnabled: fc.boolean(),
    detailsSubmitted: fc.boolean(),
    requirementsDue: fc.array(
      fc.constantFrom('business_type', 'external_account', 'individual.dob.day'),
    ),
    disabledReason: fc.constantFrom(
      null,
      'requirements.past_due',
      'requirements.pending_verification',
      'rejected.other',
      'platform_paused',
      'under_review',
    ),
  });

  it('reading an account twice changes nothing, and it is enabled only while transfers are on', () => {
    fc.assert(
      fc.property(states, (read) => {
        const account = payoutAccountFrom(ada, read, at);
        expect(payoutAccountChanged(account, payoutAccountFrom(ada, read, later, account))).toBe(
          false,
        );
        // As the table's check has it.
        expect(account.status !== 'enabled' || account.transfersActive).toBe(true);
      }),
    );
  });
});

describe('readyToBePaid', () => {
  it('is true only for an enabled account', () => {
    expect(readyToBePaid({ status: 'enabled' })).toBe(true);
    expect(readyToBePaid({ status: 'restricted' })).toBe(false);
    expect(readyToBePaid({ status: 'onboarding' })).toBe(false);
    expect(readyToBePaid({ status: 'disabled' })).toBe(false);
    expect(readyToBePaid(null)).toBe(false);
  });
});

describe('parseCountry', () => {
  it('takes a two-letter code, in any case', () => {
    expect(parseCountry(' ca ')).toBe('CA');
    expect(parseCountry('US')).toBe('US');
  });

  it.each(['', 'C', 'CAN', '12', 'C1', 'É1'])('refuses %j', (value) => {
    expect(() => parseCountry(value)).toThrow(Validation);
    expect(() => parseCountry(value)).toThrow(
      expect.objectContaining({
        code: 'invalid_country',
        fieldErrors: [expect.objectContaining({ path: 'country' })],
      }),
    );
  });
});

describe('payeesOf', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((n) => `00000000-0000-7000-8000-00000000000${n}`) as [
    string,
    string,
    string,
  ];

  it('is the members paid a share or a fixed amount, in the split order', () => {
    const split: SplitLine[] = [
      { userId: a, kind: 'fixed', cents: 50_000 },
      { userId: b, kind: 'credit' },
      { userId: c, kind: 'share', bps: 10_000 },
    ];
    expect(payeesOf(split)).toEqual([a, c]);
    expect(split.map(isPaidLine)).toEqual([true, false, true]);
  });

  it('is nobody when every role pays credit only', () => {
    expect(payeesOf([{ userId: a, kind: 'credit' }])).toEqual([]);
  });
});
