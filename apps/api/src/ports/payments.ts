import type { ChargeMoves } from '../domain/ledger.js';
import type { ConnectedAccountState } from '../domain/payout-accounts.js';
import type { RequestHeaders } from './identity.js';

/**
 * Where the payment provider sends an event: `platform` for what happens on Troupe's own account,
 * `connect` for what happens on members' connected accounts (#37). Each endpoint has its own
 * signing secret.
 */
export const PAYMENT_ENDPOINTS = ['platform', 'connect'] as const;
export type PaymentEndpoint = (typeof PAYMENT_ENDPOINTS)[number];

/** One event from the payment provider, as it sent it. */
export interface PaymentEvent {
  /** The provider's id, such as `evt_…`: the same on every delivery of the event. */
  readonly id: string;
  /** What happened, such as `checkout.session.completed`. */
  readonly type: string;
  /** The connected account it happened on (`acct_…`) for a `connect` event; null otherwise. */
  readonly account: string | null;
  /** Live mode. Troupe runs in test mode only, and refuses these. */
  readonly livemode: boolean;
  /** When the provider created it. */
  readonly createdAt: Date;
  /** The whole event, parsed, for handlers to read. */
  readonly payload: Readonly<Record<string, unknown>>;
}

export type PaymentWebhookReceipt =
  | { readonly ok: true; readonly event: PaymentEvent }
  /**
   * `unconfigured`: the endpoint has no signing secret, so nothing it receives can be trusted.
   * `signature`: missing, not signed with the endpoint's secret, or signed more than five minutes
   * before it arrived. `payload`: signed, but not an event Troupe reads, or a connected account's
   * event at the platform's endpoint, or the other way round.
   */
  | { readonly ok: false; readonly reason: 'unconfigured' | 'signature' | 'payload' };

/** Checks and reads the payment provider's webhooks. */
export interface PaymentWebhooks {
  /** For logs, for example `stripe`. */
  readonly provider: string;
  /**
   * Checks the signature over the exact bytes received, with `endpoint`'s secret and as of
   * `receivedAt`, before anything is parsed, then reads the event. Never throws for a bad
   * request: that is a receipt with `ok: false`, which never quotes the secret.
   */
  receive(
    endpoint: PaymentEndpoint,
    headers: RequestHeaders,
    body: string,
    receivedAt: Date,
  ): Promise<PaymentWebhookReceipt>;
}

/** A payment into Troupe's own account (a PaymentIntent), as the ledger reads it. */
export interface PaymentRecord {
  /** `pi_…` */
  readonly id: string;
  /** The provider's status. The ledger records only `succeeded` payments. */
  readonly status: string;
  /** What the provider received, in cents. */
  readonly amountCents: number;
  /** Lowercase, as the provider gives it. */
  readonly currency: string;
  /** Troupe's tag says whose income it is (`readPaymentTag`). */
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: Date;
  /** Its latest charge, with how much of it was refunded and whether it was disputed. */
  readonly charge: {
    /** `ch_…` */
    readonly id: string;
    readonly refundedCents: number;
    readonly disputed: boolean;
  } | null;
}

/** A charge on Troupe's own account, with everything that has moved money for it. */
export interface ChargeRecord extends ChargeMoves {
  /** `ch_…` */
  readonly id: string;
  /** The payment it belongs to; null for a charge made without one. */
  readonly paymentIntentId: string | null;
  readonly amountCents: number;
  readonly currency: string;
  readonly refundedCents: number;
  /** From the payment's billing details, when the payer gave them. */
  readonly payerEmail: string | null;
  readonly payerCountry: string | null;
  readonly createdAt: Date;
}

/** The payments listed, newest first, and whether they are all there are. */
export interface PaymentList {
  readonly payments: readonly PaymentRecord[];
  /** False when there were more than the limit asked for. */
  readonly complete: boolean;
}

/** Troupe's own account with the provider: where it is, and where it can send money. */
export interface PlatformAccount {
  /** ISO 3166-1 alpha-2, uppercase. */
  readonly country: string;
  /** The countries of the connected accounts it can transfer money to, its own among them. */
  readonly transferCountries: readonly string[];
}

/** A connected account to make for a member, who finishes it on the provider's pages. */
export interface NewConnectedAccount {
  /** ISO 3166-1 alpha-2, uppercase: where the member lives. */
  readonly country: string;
  /** Filled in on the provider's pages, where the member can change it; null to ask there. */
  readonly email: string | null;
  /** Kept in the account's metadata, to tell whose it is. */
  readonly userId: string;
  /**
   * A member in another country than Troupe's account takes Stripe's recipient service agreement,
   * which lets them receive transfers there but not take payments.
   */
  readonly crossBorder: boolean;
  /** The same key makes the same account, so a retry never makes a second one. */
  readonly idempotencyKey: string;
}

/** Where a member goes back to from the provider's onboarding. */
export interface OnboardingUrls {
  /** When they finished, or left. */
  readonly returnUrl: string;
  /** When the link had expired or was used already: the app asks for a new one. */
  readonly refreshUrl: string;
}

/** A link to the provider's pages for a connected account. It works once, and soon expires. */
export interface AccountLink {
  readonly url: string;
  /** When it stops working; null when the provider doesn't say. */
  readonly expiresAt: Date | null;
}

/**
 * Calls to the payment provider: Stripe, in test mode only. None is made inside a unit of work,
 * so a slow or failing call holds no lock and has nothing to roll back. Features add the calls
 * they make (#37 onwards), each with contract tests against stripe-mock.
 */
export interface Payments {
  /** For logs, for example `stripe`. */
  readonly provider: string;
  /**
   * Reads an event back from the provider, which keeps them for 30 days: one on the platform, or
   * on the connected `account` it happened on. Null when it has no event by that id there.
   */
  retrieveEvent(eventId: string, account: string | null): Promise<PaymentEvent | null>;
  /** Reads a payment on Troupe's own account; null when the provider has none by that id. */
  retrievePayment(paymentIntentId: string): Promise<PaymentRecord | null>;
  /**
   * Reads a charge on Troupe's own account with its balance transaction, its refunds and their
   * balance transactions, and its disputes and theirs; null when the provider has none by that id.
   */
  retrieveCharge(chargeId: string): Promise<ChargeRecord | null>;
  /** The payments made on Troupe's own account since `since`, newest first, at most `limit`. */
  listPayments(since: Date, limit: number): Promise<PaymentList>;
  /** Troupe's own account. It doesn't change while Troupe runs, so it can be read once. */
  platformAccount(): Promise<PlatformAccount>;
  /**
   * Makes a connected account that Troupe can transfer money to, onboarded on the provider's own
   * pages, with its Express dashboard.
   */
  createConnectedAccount(account: NewConnectedAccount): Promise<ConnectedAccountState>;
  /** Reads a connected account; null when the provider has none by that id. */
  retrieveConnectedAccount(accountId: string): Promise<ConnectedAccountState | null>;
  /** A link to the provider's onboarding for a connected account. Never log or keep it. */
  createOnboardingLink(accountId: string, urls: OnboardingUrls): Promise<AccountLink>;
  /** A link that signs the member in to their account's dashboard. Never log or keep it. */
  createDashboardLink(accountId: string): Promise<AccountLink>;
}
