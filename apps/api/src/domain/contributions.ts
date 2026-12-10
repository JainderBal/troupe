import type { Cost } from './costs.js';
import { InvalidState, NotFound } from './errors.js';
import type { Currency } from './money.js';
import { localTime } from './timezones.js';

/**
 * Collecting a cost's shares (#43). Once everyone approved a cost, Troupe asks each member with a
 * share for it, except its buyer, who pays theirs straight to the vendor: a contribution each.
 * A member pays theirs through Stripe Checkout, and the money waits in Troupe's Stripe account
 * until the rules release it (#44). It is the members' own money: backers' never pays a cost.
 */
export const CONTRIBUTION_STATUSES = ['requested', 'paid', 'refunded', 'cancelled'] as const;
export type ContributionStatus = (typeof CONTRIBUTION_STATUSES)[number];

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long a Checkout to pay a share stays open: the longest Stripe allows. */
export const CHECKOUT_LIFETIME_MS = DAY_MS;
/**
 * The shortest a Checkout to pay a share stays open. Stripe requires 30 minutes from the moment it
 * creates one, a little after Troupe asks, so a minute more.
 */
export const CHECKOUT_MIN_LIFETIME_MS = 31 * MINUTE_MS;
/**
 * A Checkout that stops taking payment sooner than this is replaced rather than handed out again,
 * so a member never lands on a page that closes as they pay.
 */
export const CHECKOUT_REUSE_MARGIN_MS = 30 * MINUTE_MS;

/** The keys Troupe puts on a share's Checkout and on the payment it makes. */
export const CONTRIBUTION_METADATA = {
  contributionId: 'troupe_contribution_id',
  costId: 'troupe_cost_id',
} as const;

export interface Contribution {
  readonly id: string;
  readonly costId: string;
  readonly projectId: string;
  /** Who owes it: an owner or member with a share of the cost. */
  readonly userId: string;
  readonly amountCents: number;
  readonly currency: Currency;
  readonly status: ContributionStatus;
  /** The newest Checkout opened to pay it, and when it stops taking payment. */
  readonly checkoutSessionId: string | null;
  readonly checkoutExpiresAt: Date | null;
  /** How many Checkouts were opened to pay it: each one's key counts them. */
  readonly payAttempts: number;
  /** The payment that paid it, and its charge once read. */
  readonly paymentIntentId: string | null;
  readonly chargeId: string | null;
  /**
   * What Stripe kept of the payment, once Troupe read it, in the currency Stripe settled it in:
   * the cost's, unless Stripe converted it.
   */
  readonly feeCents: number | null;
  readonly paidAt: Date | null;
  /** The project's day Troupe last reminded them on, `YYYY-MM-DD`. */
  readonly remindedOn: string | null;
  /** When Troupe stopped asking for it, as its cost ended. */
  readonly cancelledAt: Date | null;
  /** The transfer that sent what it paid, less Stripe's fee, to the cost's buyer (#44). */
  readonly transferId: string | null;
  readonly releasedAt: Date | null;
  /**
   * The refund that gave back what it paid, less Stripe's fee, once its cost ended (#44): null
   * when there was nothing left to give back, or a dispute gave it back instead.
   */
  readonly refundId: string | null;
  readonly refundedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function contributionNotFound(): NotFound {
  return new NotFound('contribution_not_found', 'You have no such share to pay.');
}

/**
 * The contributions an approved cost asks for: one per share above zero, but its buyer's, as the
 * buyer pays theirs straight to the vendor. None when nobody else owes anything.
 */
export function contributionsOf(cost: Cost, ids: () => string, at: Date): Contribution[] {
  return cost.shares
    .filter(({ userId, amountCents }) => amountCents > 0 && userId !== cost.buyerId)
    .map(({ userId, amountCents }) => ({
      id: ids(),
      costId: cost.id,
      projectId: cost.projectId,
      userId,
      amountCents,
      currency: cost.currency,
      status: 'requested',
      checkoutSessionId: null,
      checkoutExpiresAt: null,
      payAttempts: 0,
      paymentIntentId: null,
      chargeId: null,
      feeCents: null,
      paidAt: null,
      remindedOn: null,
      cancelledAt: null,
      transferId: null,
      releasedAt: null,
      refundId: null,
      refundedAt: null,
      createdAt: at,
      updatedAt: at,
    }));
}

/**
 * Checks that a member can pay their share now: it is still asked for, its cost is collecting, and
 * its deadline hasn't passed.
 *
 * @throws InvalidState `contribution_paid`, `contribution_closed` or `cost_deadline_passed`
 */
export function assertPayable(contribution: Contribution, cost: Cost, now: Date): void {
  if (contribution.status === 'paid') {
    throw new InvalidState('contribution_paid', 'Your share is paid. Thank you!');
  }
  if (contribution.status !== 'requested' || cost.status !== 'funding') {
    throw new InvalidState('contribution_closed', 'This share is no longer asked for.', {
      details: { status: contribution.status, costStatus: cost.status },
    });
  }
  if (now.getTime() >= cost.deadline.getTime()) {
    throw new InvalidState('cost_deadline_passed', "This cost's deadline to pay has passed.", {
      details: { deadline: cost.deadline.toISOString() },
    });
  }
}

/**
 * When a new Checkout to pay a share stops taking payment: a day ahead, or at the cost's
 * deadline if that comes first, though never sooner than Stripe allows.
 */
export function checkoutExpiresAt(cost: Pick<Cost, 'deadline'>, now: Date): Date {
  const latest = now.getTime() + CHECKOUT_LIFETIME_MS;
  const earliest = now.getTime() + CHECKOUT_MIN_LIFETIME_MS;
  return new Date(Math.max(earliest, Math.min(latest, cost.deadline.getTime())));
}

/** Whether the share's newest Checkout can be handed out again: it stays open long enough. */
export function checkoutReusable(contribution: Contribution, now: Date): boolean {
  return (
    contribution.checkoutSessionId !== null &&
    contribution.checkoutExpiresAt !== null &&
    contribution.checkoutExpiresAt.getTime() - now.getTime() > CHECKOUT_REUSE_MARGIN_MS
  );
}

/** The share with one more Checkout reserved, whose key the count makes. */
export function reservedContribution(contribution: Contribution, at: Date): Contribution {
  return { ...contribution, payAttempts: contribution.payAttempts + 1, updatedAt: at };
}

/** The share with its newest Checkout. */
export function openedContribution(
  contribution: Contribution,
  checkout: { readonly id: string; readonly expiresAt: Date },
  at: Date,
): Contribution {
  return {
    ...contribution,
    checkoutSessionId: checkout.id,
    checkoutExpiresAt: checkout.expiresAt,
    updatedAt: at,
  };
}

/** The share paid by `paymentIntentId`. */
export function paidContribution(
  contribution: Contribution,
  paymentIntentId: string,
  at: Date,
): Contribution {
  if (contribution.status !== 'requested') {
    throw new Error(`Contribution ${contribution.id} is ${contribution.status}: it can't be paid.`);
  }
  return { ...contribution, status: 'paid', paymentIntentId, paidAt: at, updatedAt: at };
}

/** The paid share with what Stripe kept of its payment, read from its charge. */
export function settledContribution(
  contribution: Contribution,
  chargeId: string,
  feeCents: number,
  at: Date,
): Contribution {
  return { ...contribution, chargeId, feeCents, updatedAt: at };
}

/** The share no longer asked for, as its cost ended before it was paid. */
export function cancelledContribution(contribution: Contribution, at: Date): Contribution {
  if (contribution.status !== 'requested') {
    throw new Error(`Contribution ${contribution.id} is ${contribution.status}: it can't cancel.`);
  }
  return { ...contribution, status: 'cancelled', cancelledAt: at, updatedAt: at };
}

/** Why a member isn't reminded of their share just now (#45). */
export type ReminderSkip = 'deadline_passed' | 'asked_today' | 'reminded_today';

/**
 * Why a member whose share is asked for isn't due a reminder on `day`, the project's day: its
 * deadline passed, Troupe asked them that day, or someone reminded them that day already, whoever
 * reminds them, Troupe included. Null when one is due.
 */
export function reminderSkip(
  contribution: Pick<Contribution, 'remindedOn'>,
  cost: Pick<Cost, 'deadline'>,
  day: string,
  askedOn: string,
  now: Date,
): ReminderSkip | null {
  if (now.getTime() >= cost.deadline.getTime()) return 'deadline_passed';
  if (day <= askedOn) return 'asked_today';
  if (contribution.remindedOn === day) return 'reminded_today';
  return null;
}

/**
 * Whether Troupe reminds the member of their share on `day`, the project's day: once a day, while
 * it is asked for and its cost collecting, from the day after Troupe asked, until its deadline.
 */
export function reminderDue(
  contribution: Contribution,
  cost: Pick<Cost, 'status' | 'deadline'>,
  day: string,
  askedOn: string,
  now: Date,
): boolean {
  return (
    contribution.status === 'requested' &&
    cost.status === 'funding' &&
    reminderSkip(contribution, cost, day, askedOn, now) === null
  );
}

/**
 * What asking a member for their share, or reminding them of it, says: the cost and the share,
 * and the day to pay by, in the project's time zone.
 */
export function askedPayload(
  contribution: Contribution,
  cost: Pick<Cost, 'id' | 'purpose' | 'deadline'>,
  timezone: string,
): Record<string, string | number> {
  return {
    costId: cost.id,
    contributionId: contribution.id,
    userId: contribution.userId,
    purpose: cost.purpose,
    amountCents: contribution.amountCents,
    currency: contribution.currency,
    deadline: cost.deadline.toISOString(),
    payBy: localTime(cost.deadline, timezone).day,
  };
}

/** The share once Troupe reminded its member on `day`. */
export function remindedContribution(
  contribution: Contribution,
  day: string,
  at: Date,
): Contribution {
  return { ...contribution, remindedOn: day, updatedAt: at };
}

/** Whether every share a cost asked for is paid. */
export function allPaid(contributions: readonly Contribution[]): boolean {
  return contributions.every(({ status }) => status === 'paid');
}

/** Whether Troupe read the charge of the share's payment, which releasing it needs (#44). */
export function settled(
  contribution: Contribution,
): contribution is Contribution & { readonly chargeId: string; readonly feeCents: number } {
  return contribution.chargeId !== null && contribution.feeCents !== null;
}

/** The paid share once its money went to the buyer, by `transferId` when there was any (#44). */
export function releasedContribution(
  contribution: Contribution,
  transferId: string | null,
  at: Date,
): Contribution {
  if (contribution.status !== 'paid' || contribution.releasedAt !== null) {
    throw new Error(`Contribution ${contribution.id} can't be released.`);
  }
  return { ...contribution, transferId, releasedAt: at, updatedAt: at };
}

/** The paid share once what it paid was given back, by `refundId` when there was any (#44). */
export function refundedContribution(
  contribution: Contribution,
  refundId: string | null,
  at: Date,
): Contribution {
  if (contribution.status !== 'paid' || contribution.releasedAt !== null) {
    throw new Error(`Contribution ${contribution.id} can't be refunded.`);
  }
  return { ...contribution, status: 'refunded', refundId, refundedAt: at, updatedAt: at };
}

/** Whether nothing members paid for an ended cost is still to give back (#44). */
export function allRefunded(contributions: readonly Contribution[]): boolean {
  return contributions.every(({ status }) => status !== 'paid');
}
