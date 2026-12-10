/**
 * Where a Stripe event stands (#36): `pending` until its handlers succeed (`processed`), no
 * handler wants it (`ignored`), or its attempts run out (`failed`, until an operator replays it).
 */
export const STRIPE_EVENT_STATUSES = ['pending', 'processed', 'ignored', 'failed'] as const;
export type StripeEventStatus = (typeof STRIPE_EVENT_STATUSES)[number];

/** Stripe's event ids, such as `evt_1Q2w3E4r5T6y7U8i`. */
export const STRIPE_EVENT_ID = /^evt_[A-Za-z0-9_]+$/;

/** Stripe's connected account ids, such as `acct_1Q2w3E4r5T6y7U8i`. */
export const STRIPE_ACCOUNT_ID = /^acct_[A-Za-z0-9]+$/;

/** The longest error kept with an event, in code points; a longer one is cut short. */
export const MAX_STRIPE_EVENT_ERROR_LENGTH = 1_000;

/**
 * How long a processed or ignored event is kept: 30 days, as long as Stripe keeps it. Its payload
 * can name the people who paid, and what Troupe needs of it is in the records its handlers wrote.
 */
export const STRIPE_EVENT_RETENTION_MS = 30 * 24 * 60 * 60_000;

/** Why an attempt failed, as an event keeps it: one line at most, and never empty. */
export function stripeEventError(message: string): string {
  const line = message.replace(/\s+/gu, ' ').trim();
  const kept = line === '' ? 'The handler failed without a message.' : line;
  return [...kept].slice(0, MAX_STRIPE_EVENT_ERROR_LENGTH).join('');
}
