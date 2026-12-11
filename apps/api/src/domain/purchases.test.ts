import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import {
  abandonPurchase,
  holdsQuantity,
  MAX_PURCHASE_QUANTITY,
  newPurchase,
  parseQuantity,
  PURCHASE_HOLD_GRACE_MS,
  type Purchase,
  settlePurchase,
  withCheckout,
} from './purchases.js';

const at = new Date('2026-12-10T10:00:00.000Z');
const later = new Date('2026-12-10T10:20:00.000Z');
const expiresAt = new Date('2026-12-10T11:00:00.000Z');
const ids = {
  id: '00000000-0000-7000-8000-0000000000e1',
  projectId: '00000000-0000-7000-8000-0000000000a1',
  offerId: '00000000-0000-7000-8000-0000000000c1',
};

function open(quantity = 2): Purchase {
  return newPurchase(ids, quantity, at, expiresAt);
}

describe('parseQuantity', () => {
  it('takes 1 to 10, and 1 when left out', () => {
    expect(parseQuantity(undefined)).toBe(1);
    for (const quantity of [1, 2, MAX_PURCHASE_QUANTITY]) {
      expect(parseQuantity(quantity)).toBe(quantity);
    }
  });

  it('refuses anything else, on the quantity field', () => {
    for (const quantity of [0, -1, 2.5, MAX_PURCHASE_QUANTITY + 1, Number.NaN]) {
      expect(() => parseQuantity(quantity)).toThrow(Validation);
      try {
        parseQuantity(quantity);
      } catch (error) {
        expect(error).toMatchObject({
          code: 'purchase_invalid',
          fieldErrors: [{ path: 'quantity', code: 'quantity_invalid' }],
        });
      }
    }
  });
});

describe('a purchase', () => {
  it('opens with no Checkout yet, then takes the one Stripe made', () => {
    const purchase = open();
    expect(purchase).toEqual({
      ...ids,
      quantity: 2,
      status: 'open',
      checkoutSessionId: null,
      expiresAt,
      paidAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const stripeExpiry = new Date('2026-12-10T10:59:59.000Z');
    const made = withCheckout(purchase, { id: 'cs_test_1', expiresAt: stripeExpiry }, later);
    expect(made).toMatchObject({
      checkoutSessionId: 'cs_test_1',
      expiresAt: stripeExpiry,
      updatedAt: later,
    });
    expect(withCheckout(made, { id: 'cs_test_1', expiresAt: stripeExpiry }, later)).toBe(made);
  });

  it('is paid once its Checkout completes with the money in, and expires with it', () => {
    const made = withCheckout(open(), { id: 'cs_test_1', expiresAt }, at);
    const paid = settlePurchase(
      made,
      { id: 'cs_test_1', status: 'complete', paymentStatus: 'paid' },
      later,
    );
    expect(paid).toMatchObject({ status: 'paid', paidAt: later, updatedAt: later });
    const expired = settlePurchase(
      made,
      { id: 'cs_test_1', status: 'expired', paymentStatus: 'unpaid' },
      later,
    );
    expect(expired).toMatchObject({ status: 'expired', paidAt: null });
  });

  it('settles once, and not while its Checkout is still open', () => {
    const made = withCheckout(open(), { id: 'cs_test_1', expiresAt }, at);
    const stillOpen = { id: 'cs_test_1', status: 'open', paymentStatus: 'unpaid' };
    expect(settlePurchase(made, stillOpen, later)).toBe(made);
    const paid = settlePurchase(
      made,
      { ...stillOpen, status: 'complete', paymentStatus: 'paid' },
      later,
    );
    expect(settlePurchase(paid, { ...stillOpen, status: 'expired' }, later)).toBe(paid);
    expect(withCheckout(paid, { id: 'cs_test_2', expiresAt }, later)).toBe(paid);
  });

  it('takes its Checkout from Stripe when it settles before Troupe kept it', () => {
    const paid = settlePurchase(
      open(),
      { id: 'cs_test_1', status: 'complete', paymentStatus: 'paid' },
      later,
    );
    expect(paid).toMatchObject({ status: 'paid', checkoutSessionId: 'cs_test_1' });
  });

  it('is given up when Stripe never made its Checkout, and only then', () => {
    expect(abandonPurchase(open(), later)).toMatchObject({ status: 'expired', updatedAt: later });
    const made = withCheckout(open(), { id: 'cs_test_1', expiresAt }, at);
    expect(abandonPurchase(made, later)).toBe(made);
  });

  it('holds what it sells while paid, or until an hour after its Checkout expired', () => {
    const purchase = open();
    const graceEnds = new Date(expiresAt.getTime() + PURCHASE_HOLD_GRACE_MS);
    expect(holdsQuantity(purchase, at)).toBe(true);
    expect(holdsQuantity(purchase, new Date(graceEnds.getTime() - 1))).toBe(true);
    expect(holdsQuantity(purchase, graceEnds)).toBe(false);
    expect(holdsQuantity({ status: 'paid', expiresAt }, new Date('2027-06-01'))).toBe(true);
    expect(holdsQuantity({ status: 'expired', expiresAt }, at)).toBe(false);
  });
});
