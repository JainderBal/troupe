import { describe, expect, it } from 'vitest';
import {
  MAX_STRIPE_EVENT_ERROR_LENGTH,
  STRIPE_ACCOUNT_ID,
  STRIPE_EVENT_ID,
  stripeEventError,
} from './stripe-events.js';

describe('stripeEventError', () => {
  it('keeps an error on one line', () => {
    expect(stripeEventError('  The ledger\nwas\t locked.  ')).toBe('The ledger was locked.');
  });

  it('never keeps an empty error', () => {
    expect(stripeEventError(' \n ')).toBe('The handler failed without a message.');
  });

  it('cuts a long error short, by characters rather than code units', () => {
    const kept = stripeEventError('💸'.repeat(MAX_STRIPE_EVENT_ERROR_LENGTH + 1));
    expect([...kept]).toHaveLength(MAX_STRIPE_EVENT_ERROR_LENGTH);
    expect(kept.endsWith('💸')).toBe(true);
  });
});

describe('Stripe ids', () => {
  it('match events and connected accounts only', () => {
    expect(STRIPE_EVENT_ID.test('evt_1Q2w3E4r5T6y7U8i')).toBe(true);
    expect(STRIPE_EVENT_ID.test('evt_test_1')).toBe(true);
    expect(STRIPE_EVENT_ID.test('cs_test_1')).toBe(false);
    expect(STRIPE_EVENT_ID.test('evt_1; drop table')).toBe(false);
    expect(STRIPE_ACCOUNT_ID.test('acct_1Ada')).toBe(true);
    expect(STRIPE_ACCOUNT_ID.test('acct_1Ada_2')).toBe(false);
    expect(STRIPE_ACCOUNT_ID.test('cus_1Ada')).toBe(false);
  });
});
