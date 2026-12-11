import { Validation } from './errors.js';
import type { SplitLine } from './terms.js';

/**
 * Where a member's payout account stands (#37), from what Stripe says of it:
 * - `onboarding`: they haven't finished Stripe's onboarding.
 * - `restricted`: they have, but Stripe needs more from them, or is still checking it.
 * - `enabled`: Troupe can transfer money to it, so a payout (#40) can pay them.
 * - `disabled`: Stripe rejected it, or the platform paused it. Nothing can be sent to it.
 */
export const PAYOUT_ACCOUNT_STATUSES = ['onboarding', 'restricted', 'enabled', 'disabled'] as const;
export type PayoutAccountStatus = (typeof PAYOUT_ACCOUNT_STATUSES)[number];

/**
 * A member's Stripe connected account, which Troupe pays them through: one per person. The member
 * gives their bank and identity details on Stripe's own pages, so Troupe never sees them.
 */
export interface PayoutAccount {
  readonly userId: string;
  /** `acct_…` */
  readonly stripeAccountId: string;
  /** Where the member lives: ISO 3166-1 alpha-2, uppercase. Stripe can't change it later. */
  readonly country: string;
  readonly status: PayoutAccountStatus;
  /** Whether Troupe can transfer money to it. */
  readonly transfersActive: boolean;
  /** Whether Stripe pays out what it holds to the member's bank. */
  readonly payoutsEnabled: boolean;
  /** Whether the member finished Stripe's onboarding. */
  readonly detailsSubmitted: boolean;
  /** What Stripe still needs from the member, by its own field names, never their values. */
  readonly requirementsDue: readonly string[];
  /** Stripe's reason for disabling it, such as `rejected.fraud`; null while it isn't. */
  readonly disabledReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What Stripe says of a connected account, as Troupe reads it. */
export interface ConnectedAccountState {
  /** `acct_…` */
  readonly id: string;
  readonly country: string;
  /** The status of its `transfers` capability, such as `active`; null when it has none. */
  readonly transfers: string | null;
  readonly payoutsEnabled: boolean;
  readonly detailsSubmitted: boolean;
  /** What is currently due or past due, by field name. */
  readonly requirementsDue: readonly string[];
  readonly disabledReason: string | null;
}

/** An amount in one currency, as a payout account holds it (#149). */
export interface CurrencyAmount {
  /** Lowercase ISO 4217, such as `cad`. */
  readonly currency: string;
  /** In the currency's smallest unit. Below zero when the account owes Stripe. */
  readonly amountCents: number;
}

/** What a payout account holds, by currency, as Stripe has it (#149). */
export interface ConnectedBalance {
  /** What Stripe can pay out to the member's bank now. */
  readonly available: readonly CurrencyAmount[];
  /** What came in but isn't available yet. */
  readonly pending: readonly CurrencyAmount[];
}

export const BANK_PAYOUT_STATUSES = [
  'pending',
  'in_transit',
  'paid',
  'failed',
  'canceled',
] as const;
export type BankPayoutStatus = (typeof BANK_PAYOUT_STATUSES)[number];

export function isBankPayoutStatus(value: string): value is BankPayoutStatus {
  return (BANK_PAYOUT_STATUSES as readonly string[]).includes(value);
}

/**
 * A payout from a member's payout account to their bank (#149), which Stripe makes on its own
 * schedule: not one of Troupe's payouts of a project's money (#40).
 */
export interface BankPayout {
  readonly amountCents: number;
  readonly currency: string;
  /** `pending` until Stripe sends it, `in_transit` on its way, then `paid`, `failed` or `canceled`. */
  readonly status: BankPayoutStatus;
  /** When the bank should have it, or had it. */
  readonly arrivalDate: Date;
  readonly createdAt: Date;
}

/** How many of a member's latest payouts to their bank their balance shows (#149). */
export const BANK_PAYOUTS_SHOWN = 10;

/** What a payout account holds, and its latest payouts to the bank, newest first (#149). */
export interface PayoutBalance extends ConnectedBalance {
  readonly bankPayouts: readonly BankPayout[];
}

/** Whether Stripe's reason for disabling an account means nothing can be sent to it. */
function disables(reason: string | null): boolean {
  return reason !== null && (reason.startsWith('rejected.') || reason === 'platform_paused');
}

/** The status of a payout account, from Stripe's account. */
export function payoutStatusOf(
  state: Pick<ConnectedAccountState, 'transfers' | 'detailsSubmitted' | 'disabledReason'>,
): PayoutAccountStatus {
  if (disables(state.disabledReason)) return 'disabled';
  if (state.transfers === 'active') return 'enabled';
  if (!state.detailsSubmitted) return 'onboarding';
  return 'restricted';
}

/**
 * The payout account of `userId` as Stripe has it at `now`. Kept since `existing`'s creation,
 * when Troupe had it already.
 */
export function payoutAccountFrom(
  userId: string,
  state: ConnectedAccountState,
  now: Date,
  existing: PayoutAccount | null = null,
): PayoutAccount {
  return {
    userId,
    stripeAccountId: state.id,
    country: state.country.toUpperCase(),
    status: payoutStatusOf(state),
    transfersActive: state.transfers === 'active',
    payoutsEnabled: state.payoutsEnabled,
    detailsSubmitted: state.detailsSubmitted,
    requirementsDue: [...new Set(state.requirementsDue)].sort(),
    disabledReason: state.disabledReason,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/** Whether `next` says anything about the account that `previous` didn't. */
export function payoutAccountChanged(previous: PayoutAccount, next: PayoutAccount): boolean {
  return (
    previous.status !== next.status ||
    previous.transfersActive !== next.transfersActive ||
    previous.payoutsEnabled !== next.payoutsEnabled ||
    previous.detailsSubmitted !== next.detailsSubmitted ||
    previous.disabledReason !== next.disabledReason ||
    previous.requirementsDue.join() !== next.requirementsDue.join()
  );
}

/** Whether a payout can pay its member now. */
export function readyToBePaid(account: Pick<PayoutAccount, 'status'> | null): boolean {
  return account?.status === 'enabled';
}

/**
 * A country, as an ISO 3166-1 alpha-2 code, uppercase.
 *
 * @throws Validation `invalid_country`
 */
export function parseCountry(value: string): string {
  const country = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new Validation('invalid_country', 'A country is its two-letter code, such as CA or US.', [
      { path: 'country', message: 'Expected a two-letter country code.' },
    ]);
  }
  return country;
}

/**
 * Troupe can't pay someone in `country`: Stripe can't transfer there from Troupe's account, or
 * won't make an account there that only receives transfers.
 */
export function payoutCountryUnsupported(country: string): Validation {
  return new Validation(
    'country_unsupported',
    `Stripe can't send money to ${country} from Troupe's account, so Troupe can't pay you there ` +
      'yet.',
    [{ path: 'country', message: `Payouts to ${country} aren't supported.` }],
  );
}

/**
 * Whether a member's line in the split pays them money, so they need a payout account: a share or
 * a fixed amount. A role that pays credit only doesn't.
 */
export function isPaidLine(line: Pick<SplitLine, 'kind'>): boolean {
  return line.kind !== 'credit';
}

/** The members a split pays money to, in its order. */
export function payeesOf(split: readonly SplitLine[]): string[] {
  return split.filter(isPaidLine).map((line) => line.userId);
}
