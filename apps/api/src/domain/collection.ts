import { type Campaign, type Pledge, type PledgeChange, pledgeTransition } from './campaigns.js';
import { InvalidState } from './errors.js';
import type { Currency } from './money.js';

/**
 * Collecting a campaign's pledges (#98). At its deadline a live campaign closes: under its goal it
 * has failed, and at it or over it is collecting while Troupe charges every active pledge with its
 * saved card. A backer whose charge fails has a week to pay through Checkout. The campaign is
 * funded as soon as what it collected reaches the goal; when the week is over, unpaid pledges are
 * dropped, and a campaign still short of its goal has failed after all, its paid pledges refunded.
 */

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** How long after the deadline backers whose charge failed can still pay. */
export const PAY_WINDOW_MS = 7 * DAY_MS;
/** The longest a Checkout to pay a failed charge stays open: Stripe's own limit. */
export const PAY_CHECKOUT_MS = DAY_MS;
/**
 * A Checkout to pay opens only while at least this much of the week is left: Stripe needs half an
 * hour at least, and a backer needs time to pay.
 */
export const PAY_CHECKOUT_MIN_MS = HOUR_MS;

/** Whether a live campaign's deadline has come, so it is due to close. */
export function closeDue(campaign: Pick<Campaign, 'status' | 'deadline'>, at: Date): boolean {
  return campaign.status === 'live' && at.getTime() >= campaign.deadline.getTime();
}

/**
 * Whether a campaign that collected is due to settle: once the week to pay is over, or at once
 * when its project was cancelled (#99).
 */
export function settleDue(
  campaign: Pick<Campaign, 'status' | 'collectUntil' | 'settledAt'>,
  at: Date,
): boolean {
  if (campaign.settledAt !== null || campaign.collectUntil === null) return false;
  if (campaign.status === 'cancelled') return true;
  return (
    (campaign.status === 'collecting' || campaign.status === 'funded') &&
    at.getTime() >= campaign.collectUntil.getTime()
  );
}

/** Whether the campaign was cancelled with its project after collecting (#99): it gives back. */
export function cancelledAfterCollecting(
  campaign: Pick<Campaign, 'status' | 'collectUntil'>,
): boolean {
  return campaign.status === 'cancelled' && campaign.collectUntil !== null;
}

function changed(campaign: Campaign, at: Date): Campaign {
  return { ...campaign, version: campaign.version + 1, updatedAt: at };
}

/**
 * Closes a live campaign at its deadline, given what its active pledges add up to: under the goal
 * it has failed; at it or over it, it is collecting, until a week after the deadline.
 *
 * @throws InvalidState `campaign_not_live`, or `deadline_not_reached` before the deadline
 */
export function closedCampaign(campaign: Campaign, activeCents: number, at: Date): Campaign {
  if (campaign.status !== 'live') {
    throw new InvalidState('campaign_not_live', 'The campaign is not live.');
  }
  if (!closeDue(campaign, at)) {
    throw new InvalidState(
      'deadline_not_reached',
      'The campaign is taking pledges until its deadline.',
    );
  }
  if (activeCents < campaign.goalCents) {
    return { ...changed(campaign, at), status: 'failed', endedAt: at };
  }
  return {
    ...changed(campaign, at),
    status: 'collecting',
    collectUntil: new Date(campaign.deadline.getTime() + PAY_WINDOW_MS),
  };
}

/** A collecting campaign once what it collected reaches its goal: funded. Null otherwise. */
export function fundedCampaign(
  campaign: Campaign,
  collectedCents: number,
  at: Date,
): Campaign | null {
  if (campaign.status !== 'collecting' || collectedCents < campaign.goalCents) return null;
  return { ...changed(campaign, at), status: 'funded', endedAt: at };
}

/**
 * Settles a campaign once the week to pay is over. One that collected its goal is funded (it was
 * already, unless the last payment came with the week's end); one that didn't has failed.
 *
 * @throws InvalidState `campaign_not_settling` when it isn't due
 */
export function settledCampaign(campaign: Campaign, collectedCents: number, at: Date): Campaign {
  if (!settleDue(campaign, at)) {
    throw new InvalidState('campaign_not_settling', 'The campaign has nothing to settle now.');
  }
  const settled = { ...changed(campaign, at), settledAt: at };
  if (campaign.status === 'funded' || campaign.status === 'cancelled') return settled;
  return collectedCents >= campaign.goalCents
    ? { ...settled, status: 'funded', endedAt: at }
    : { ...settled, status: 'failed', endedAt: at };
}

/**
 * Cancels a live campaign before its deadline, as an owner: nothing is charged, and every card is
 * let go.
 *
 * @throws InvalidState `campaign_not_live`, also once the deadline has come
 */
export function cancelledCampaign(campaign: Campaign, actorId: string, at: Date): Campaign {
  if (campaign.status !== 'live' || closeDue(campaign, at)) {
    throw new InvalidState(
      'campaign_not_live',
      'Only a live campaign can be cancelled: once its deadline has passed, it is charged or let go.',
    );
  }
  return { ...changed(campaign, at), status: 'cancelled', endedAt: at, endedBy: actorId };
}

/**
 * The campaign of a project cancelled after it collected (#99): by the member whose approval was
 * the last, or by Troupe (`by` null) when the project didn't ship in time. Its paid pledges are
 * refunded, less Stripe's fee, and the rest let go: it is unsettled again, whatever it settled as
 * before, so that the next sweep settles it as cancelled.
 *
 * @throws InvalidState `campaign_not_collected` unless it is collecting or funded
 */
export function projectCancelledCampaign(
  campaign: Campaign,
  by: string | null,
  at: Date,
): Campaign {
  if (campaign.status !== 'collecting' && campaign.status !== 'funded') {
    throw new InvalidState(
      'campaign_not_collected',
      'Only a project whose campaign collected its pledges is cancelled this way.',
    );
  }
  return {
    ...changed(campaign, at),
    status: 'cancelled',
    endedAt: at,
    endedBy: by,
    settledAt: null,
  };
}

/**
 * Until when a backer can pay a failed charge: the end of the week, while the campaign is still
 * collecting or funded and not settled; null when they can't, or the pledge isn't waiting.
 */
export function payableUntil(
  pledge: Pick<Pledge, 'status'>,
  campaign: Pick<Campaign, 'status' | 'collectUntil' | 'settledAt'>,
  at: Date,
): Date | null {
  if (pledge.status !== 'payment_failed' || campaign.collectUntil === null) return null;
  if (campaign.status !== 'collecting' && campaign.status !== 'funded') return null;
  if (campaign.settledAt !== null || at.getTime() >= campaign.collectUntil.getTime()) return null;
  return campaign.collectUntil;
}

/**
 * When a Checkout to pay a failed charge, opened at `at`, ends: a day later, or at the end of the
 * week if that comes first.
 *
 * @throws InvalidState `pledge_paid`, `pledge_not_payable` for any other pledge that doesn't wait
 *   to be paid, or whose project was cancelled (#99), and `payment_window_closed` with less than
 *   an hour of the week left
 */
export function payCheckoutExpiresAt(
  pledge: Pick<Pledge, 'status'>,
  campaign: Pick<Campaign, 'status' | 'collectUntil' | 'settledAt'>,
  at: Date,
): Date {
  if (pledge.status === 'paid') {
    throw new InvalidState('pledge_paid', 'This pledge is paid. Thank you!');
  }
  if (pledge.status !== 'payment_failed') {
    throw new InvalidState('pledge_not_payable', 'This pledge has nothing to pay.');
  }
  if (campaign.status === 'cancelled') {
    throw new InvalidState(
      'pledge_not_payable',
      'The project was cancelled, so this pledge has nothing to pay.',
    );
  }
  const until = payableUntil(pledge, campaign, at);
  if (until === null || until.getTime() - at.getTime() < PAY_CHECKOUT_MIN_MS) {
    throw new InvalidState('payment_window_closed', 'The week to pay this pledge is over.');
  }
  return new Date(Math.min(at.getTime() + PAY_CHECKOUT_MS, until.getTime()));
}

/** What Stripe settled a payment as, in the currency it settled it in. */
export interface SettledPayment {
  /** What was paid, in the payment's own currency. */
  readonly amountCents: number;
  /** How much of it has gone back already. */
  readonly refundedCents: number;
  /** The payment in the currency Stripe settled it in, and Stripe's fee in that currency. */
  readonly grossCents: number;
  readonly feeCents: number;
}

/**
 * What refunding a paid pledge gives back: what was paid, less the share Stripe kept as its fee,
 * less anything already given back. Troupe never pays Stripe's fees. The fee is in the currency
 * Stripe settled the payment in, which can differ from the payment's own, so its share is taken at
 * the payment's own rate: `fee × amount ÷ gross`, to the cent.
 */
export function refundableCents(payment: SettledPayment): number {
  const feeShare =
    payment.grossCents <= 0
      ? 0
      : Math.round((payment.feeCents * payment.amountCents) / payment.grossCents);
  return Math.max(0, payment.amountCents - feeShare - payment.refundedCents);
}

/** A paid pledge due its refund (#99), with what the ledger knows of its payment. */
export interface OwedRefund {
  readonly currency: Currency;
  /** What the backer pledged, and paid. */
  readonly amountCents: number;
  /** The payment as the ledger recorded it, once it knows what Stripe kept; null before. */
  readonly payment: SettledPayment | null;
}

/** Refunds a project owes its backers in one currency, until they go out (#99). */
export interface RefundsOwed {
  readonly currency: Currency;
  readonly cents: number;
  /** How many backers they go to. */
  readonly backers: number;
}

/**
 * What a project owes its backers in refunds still to go out (#99), in each currency, in
 * alphabetical order: what refunding each pledge gives back, or what was paid while the ledger
 * doesn't know Stripe's fee yet. A payment that has nothing left to give back owes nothing.
 */
export function refundsOwedOf(owed: readonly OwedRefund[]): RefundsOwed[] {
  const totals = new Map<Currency, RefundsOwed>();
  for (const { currency, amountCents, payment } of owed) {
    const cents = payment === null ? amountCents : refundableCents(payment);
    if (cents === 0) continue;
    const total = totals.get(currency) ?? { currency, cents: 0, backers: 0 };
    totals.set(currency, { currency, cents: total.cents + cents, backers: total.backers + 1 });
  }
  return [...totals.values()].sort((a, b) => (a.currency < b.currency ? -1 : 1));
}

/** Stripe's code for a failed charge, as Troupe keeps it: a short code, or `card_error`. */
export function chargeFailureOf(code: string | null | undefined): string {
  return code !== null && code !== undefined && /^[a-z_]{1,64}$/.test(code) ? code : 'card_error';
}

/**
 * Whether a paid pledge is due its refund: its campaign failed after collecting, or was cancelled
 * with its project (#99).
 */
export function refundDue(
  pledge: Pick<Pledge, 'status'>,
  campaign: Pick<Campaign, 'status' | 'collectUntil'>,
): boolean {
  if (pledge.status !== 'paid' || campaign.collectUntil === null) return false;
  return campaign.status === 'failed' || campaign.status === 'cancelled';
}

/** Why a paid pledge was refunded, for its backer's email. */
export type RefundReason = 'not_collected' | 'cancelled' | 'not_shipped';

/**
 * Why a campaign gives back what was paid: it fell short, the team cancelled the project, or
 * Troupe did (no one ended it) when the project didn't ship in time.
 */
export function refundReason(campaign: Pick<Campaign, 'status' | 'endedBy'>): RefundReason {
  if (campaign.status !== 'cancelled') return 'not_collected';
  return campaign.endedBy === null ? 'not_shipped' : 'cancelled';
}

/**
 * Whether a pledge's saved card is no longer needed, so it can be taken off in Stripe: the pledge
 * was cancelled, released or dropped, or it has been paid.
 */
export function cardReleasable(pledge: Pick<Pledge, 'status' | 'paymentMethodId'>): boolean {
  if (pledge.paymentMethodId === null) return false;
  return ['cancelled', 'released', 'dropped', 'paid', 'refunded'].includes(pledge.status);
}

function moved(pledge: Pledge, change: PledgeChange, at: Date): Pledge {
  const status = pledgeTransition(pledge.status, change);
  if (status === null) {
    // Callers check the status under the pledge's lock first: this is a bug.
    throw new Error(`Pledge ${pledge.id} is ${pledge.status}: it can't ${change}.`);
  }
  return { ...pledge, status, updatedAt: at };
}

/**
 * A pledge its campaign lets go: never charged. A pending one keeps what its Checkout saved, so
 * that the card can be taken off; a charging one (#99) keeps the payment Stripe cancelled.
 */
export function releasedPledge(
  pledge: Pledge,
  at: Date,
  saved?: Pick<Pledge, 'setupIntentId' | 'paymentMethodId'>,
): Pledge {
  return { ...moved(pledge, 'release', at), ...saved, endedAt: at };
}

/** An active pledge being charged with `paymentIntentId`, made and not yet confirmed. */
export function chargingPledge(pledge: Pledge, paymentIntentId: string, at: Date): Pledge {
  return { ...moved(pledge, 'charge', at), paymentIntentId };
}

/** A pledge whose charge, or the payment its backer made after it failed, succeeded. */
export function paidPledge(pledge: Pledge, paymentIntentId: string, at: Date): Pledge {
  return { ...moved(pledge, 'succeed', at), paymentIntentId, paidAt: at };
}

/**
 * A pledge whose charge failed, with Stripe's code for why, and the hash of the new link its
 * backer pays through.
 */
export function failedPledge(
  pledge: Pledge,
  code: string,
  linkTokenHash: string,
  at: Date,
): Pledge {
  return { ...moved(pledge, 'fail', at), chargeFailure: chargeFailureOf(code), linkTokenHash };
}

/** A pledge whose backer didn't pay within the week. */
export function droppedPledge(pledge: Pledge, at: Date): Pledge {
  return { ...moved(pledge, 'drop', at), endedAt: at };
}

/** A paid pledge given back, less Stripe's fee: by the refund `refundId`, or by none for 0. */
export function refundedPledge(
  pledge: Pledge,
  refund: { readonly id: string | null; readonly amountCents: number },
  at: Date,
): Pledge {
  return {
    ...moved(pledge, 'refund', at),
    refundId: refund.id,
    refundedCents: refund.amountCents,
    endedAt: at,
  };
}

/** A pledge with the Checkout its backer pays a failed charge through, just opened. */
export function payingPledge(
  pledge: Pledge,
  checkout: { readonly id: string; readonly expiresAt: Date },
  at: Date,
): Pledge {
  return {
    ...pledge,
    payCheckoutSessionId: checkout.id,
    payCheckoutExpiresAt: checkout.expiresAt,
    updatedAt: at,
  };
}
