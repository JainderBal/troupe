import { Validation } from './errors.js';

/**
 * Purchases (#147): each Checkout a buyer opens for an offer, with how many they buy. An `open`
 * one holds what it sells against the offer's limit until Stripe says how it ended: `paid`, which
 * counts as sold, or `expired`, which gives it back. Stripe's word can come late, so an open one
 * still holds for a while after its Checkout expired, as a pending pledge holds its reward (#43).
 * The money itself is the ledger's (#39): a purchase only counts what sold.
 */
export const PURCHASE_STATUSES = ['open', 'paid', 'expired'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

/** A buyer buys from 1 to this many of an offer in one Checkout. */
export const MAX_PURCHASE_QUANTITY = 10;

/**
 * How long after its Checkout expired an open purchase still holds what it sells. Stripe's word
 * on how a Checkout ended can come late, and until it comes the buyer may have paid.
 */
export const PURCHASE_HOLD_GRACE_MS = 60 * 60_000;

export interface Purchase {
  readonly id: string;
  readonly projectId: string;
  readonly offerId: string;
  /** How many of the offer it buys, at the offer's price each. */
  readonly quantity: number;
  readonly status: PurchaseStatus;
  /** Stripe's Checkout for it, once Stripe made one; null before, and if it never did. */
  readonly checkoutSessionId: string | null;
  /** When its Checkout stops taking payment. */
  readonly expiresAt: Date;
  /** When Stripe said it was paid; null unless it is. */
  readonly paidAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * How many a buyer asks for: 1 when left out.
 *
 * @throws Validation `purchase_invalid` for a quantity that isn't from 1 to 10
 */
export function parseQuantity(quantity: number | undefined): number {
  const asked = quantity ?? 1;
  if (Number.isInteger(asked) && asked >= 1 && asked <= MAX_PURCHASE_QUANTITY) return asked;
  const message = `A buyer buys from 1 to ${String(MAX_PURCHASE_QUANTITY)} at once.`;
  throw new Validation('purchase_invalid', message, [
    { path: 'quantity', code: 'quantity_invalid', message },
  ]);
}

/** A buyer's purchase, open while its Checkout is. */
export function newPurchase(
  ids: { readonly id: string; readonly projectId: string; readonly offerId: string },
  quantity: number,
  at: Date,
  expiresAt: Date,
): Purchase {
  return {
    ...ids,
    quantity,
    status: 'open',
    checkoutSessionId: null,
    expiresAt,
    paidAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

/** The open purchase, with the Checkout Stripe made for it; the same purchase otherwise. */
export function withCheckout(
  purchase: Purchase,
  checkout: { readonly id: string; readonly expiresAt: Date },
  at: Date,
): Purchase {
  if (purchase.status !== 'open' || purchase.checkoutSessionId === checkout.id) return purchase;
  return {
    ...purchase,
    checkoutSessionId: checkout.id,
    expiresAt: checkout.expiresAt,
    updatedAt: at,
  };
}

/** What Stripe says of a purchase's Checkout. */
export interface CheckoutOutcome {
  readonly id: string;
  /** `open`, `complete` or `expired`, as Stripe has it. */
  readonly status: string;
  /** `paid`, `unpaid` or `no_payment_required`, as Stripe has it. */
  readonly paymentStatus: string;
}

/**
 * The purchase as its Checkout ended: `paid` once it completed with the money in, `expired` once
 * it expired. An open Checkout, or a purchase settled already, changes nothing: a purchase is
 * settled once.
 */
export function settlePurchase(purchase: Purchase, checkout: CheckoutOutcome, at: Date): Purchase {
  if (purchase.status !== 'open') return purchase;
  const opened = purchase.checkoutSessionId ?? checkout.id;
  if (checkout.status === 'complete' && checkout.paymentStatus === 'paid') {
    return { ...purchase, checkoutSessionId: opened, status: 'paid', paidAt: at, updatedAt: at };
  }
  if (checkout.status === 'expired') {
    return { ...purchase, checkoutSessionId: opened, status: 'expired', updatedAt: at };
  }
  return purchase;
}

/** The open purchase, given up on: Stripe never made its Checkout, so nobody can pay it. */
export function abandonPurchase(purchase: Purchase, at: Date): Purchase {
  if (purchase.status !== 'open' || purchase.checkoutSessionId !== null) return purchase;
  return { ...purchase, status: 'expired', updatedAt: at };
}

/** Whether a purchase holds what it sells at `at`: one paid, or one whose Checkout may still be. */
export function holdsQuantity(purchase: Pick<Purchase, 'status' | 'expiresAt'>, at: Date): boolean {
  if (purchase.status === 'paid') return true;
  return (
    purchase.status === 'open' &&
    purchase.expiresAt.getTime() + PURCHASE_HOLD_GRACE_MS > at.getTime()
  );
}
