import type { ChargeMoves } from '../domain/ledger.js';
import type {
  BankPayout,
  ConnectedAccountState,
  ConnectedBalance,
} from '../domain/payout-accounts.js';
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
  /**
   * Why its last attempt to charge failed, in the provider's words for it, such as
   * `card_declined` or `authentication_required`; null when none failed. Never the card's details.
   */
  readonly failureCode: string | null;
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
  /** Where the provider writes to the member about their account: one they proved is theirs. */
  readonly email: string;
  /** Kept in the account's metadata, to tell whose it is. */
  readonly userId: string;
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

/** A backer's customer on Troupe's own account (#97), whom their saved card belongs to. */
export interface NewCustomer {
  readonly email: string;
  /** Troupe's ids, to tell whose it is. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The same key makes the same customer, so a retry never makes a second one. */
  readonly idempotencyKey: string;
}

/**
 * A Checkout in setup mode (#97): the payer saves a card on the provider's own page, so that it
 * can be charged later without them, and pays nothing now.
 */
export interface NewSetupCheckout {
  readonly customerId: string;
  /** Lowercase: the currency the card is saved for, which it is charged in later. */
  readonly currency: string;
  /** Where the payer lands once their card is saved. */
  readonly successUrl: string;
  /** Where the payer goes back to when they leave the page. */
  readonly cancelUrl: string;
  /** When the page stops taking the card: from 30 minutes to 24 hours ahead. */
  readonly expiresAt: Date;
  /** Troupe's ids, on the Checkout and on the card's SetupIntent. */
  readonly metadata: Readonly<Record<string, string>>;
  readonly idempotencyKey: string;
}

/** A setup-mode Checkout, just opened. Its URL is the payer's to open: never log or keep it. */
export interface SetupCheckout {
  /** `cs_…` */
  readonly id: string;
  readonly url: string;
  readonly expiresAt: Date;
}

/** A setup-mode Checkout as the provider has it now, with the card it saved. */
export interface SetupCheckoutState {
  readonly id: string;
  /** `open`, then `complete` once it saved a card, or `expired` when it ended without one. */
  readonly status: string;
  readonly customerId: string | null;
  readonly metadata: Readonly<Record<string, string>>;
  /** Its SetupIntent (`seti_…`), once the page made one. */
  readonly setupIntentId: string | null;
  /** The card it saved (`pm_…`), once its SetupIntent succeeded; null before. */
  readonly paymentMethodId: string | null;
}

/**
 * A payment that charges a saved card without its owner (#98). It is made unconfirmed, so that
 * Troupe can keep its id before any money moves, and confirmed after.
 */
export interface NewOffSessionPayment {
  readonly customerId: string;
  /** The saved card (`pm_…`). */
  readonly paymentMethodId: string;
  readonly amountCents: number;
  /** Lowercase. */
  readonly currency: string;
  /** What the payment is for, as the payer's receipt says it. */
  readonly description: string;
  /** Troupe's tag (`paymentMetadata`), which the ledger reads (#39), and Troupe's ids. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The same key makes the same payment, so a retry never makes a second one. */
  readonly idempotencyKey: string;
}

/** How charging a saved card ended. */
export type ChargeOutcome =
  /** The money moved. */
  | { readonly status: 'succeeded' }
  /** The bank hasn't answered yet: the provider's webhook says how it ends. */
  | { readonly status: 'processing' }
  /**
   * The card was declined, or its bank wants its owner to confirm the payment themselves. `code`
   * is the provider's, such as `card_declined` or `authentication_required`.
   */
  | { readonly status: 'failed'; readonly code: string };

/** A Checkout in payment mode (#98): the payer pays once, on the provider's own page. */
export interface NewPaymentCheckout {
  /** The payer's customer, or null for a payer the page asks for their email (#43). */
  readonly customerId: string | null;
  readonly amountCents: number;
  /** Lowercase. */
  readonly currency: string;
  /** The one line the payer pays for, such as `Your pledge to Night Market`. */
  readonly description: string;
  /** Where the payer lands once they have paid. */
  readonly successUrl: string;
  /** Where the payer goes back to when they leave the page. */
  readonly cancelUrl: string;
  /** When the page stops taking payment: from 30 minutes to 24 hours ahead. */
  readonly expiresAt: Date;
  /** Troupe's ids, on the Checkout. */
  readonly metadata: Readonly<Record<string, string>>;
  /** Troupe's tag and ids, on the payment the Checkout makes, which the ledger reads (#39). */
  readonly paymentMetadata: Readonly<Record<string, string>>;
  /** Ties the payment to the transfers it later funds, such as `cost_<id>` (#43, #44). */
  readonly transferGroup?: string;
  /**
   * The price it sells (#38), which charges `amountCents` in `currency`: buyers see its product's
   * name. Left out, the one line is `description`, at `amountCents`.
   */
  readonly priceId?: string;
  /**
   * How many of the price it sells (#147), from 1 to 10; 1 when left out. `amountCents` is what
   * one costs, so the payer pays `quantity` times it. Only with `priceId`.
   */
  readonly quantity?: number;
  readonly idempotencyKey: string;
}

/**
 * Something Troupe sells (#38), by an id Troupe chooses, such as `troupe_offer_<id>`: saving it
 * again finds the one made, so a retry never makes a second, whatever it is called by then.
 */
export interface ProductInput {
  readonly id: string;
  /** What buyers see on Checkout. */
  readonly name: string;
  /** Troupe's ids. */
  readonly metadata: Readonly<Record<string, string>>;
}

/** What one of a product costs (#38). A price never changes: a new amount is a new price. */
export interface NewPrice {
  readonly productId: string;
  /** Lowercase. */
  readonly currency: string;
  readonly amountCents: number;
  /** Troupe's ids. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The same key makes the same price, so a retry never makes a second. */
  readonly idempotencyKey: string;
}

/** A payment-mode Checkout, just opened. Its URL is the payer's to open: never log or keep it. */
export type PaymentCheckout = SetupCheckout;

/** A payment-mode Checkout as the provider has it now. */
export interface PaymentCheckoutState {
  readonly id: string;
  /** `open`, then `complete` once paid, or `expired` when it ended without a payment. */
  readonly status: string;
  /** `paid` once the money moved; `unpaid` before. */
  readonly paymentStatus: string;
  /** The payment it made (`pi_…`), once it made one. */
  readonly paymentIntentId: string | null;
  readonly metadata: Readonly<Record<string, string>>;
  /** Its page, while it is open: read afresh, as Troupe never keeps it. */
  readonly url: string | null;
  /** When it stops taking payment. */
  readonly expiresAt: Date;
}

/** Money given back from a payment on Troupe's own account (#98, #99). */
export interface NewRefund {
  readonly paymentIntentId: string;
  /** In the payment's currency: at most what is left of it. */
  readonly amountCents: number;
  /** Troupe's ids. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The same key makes the same refund, so a retry never gives back twice. */
  readonly idempotencyKey: string;
}

export interface RefundRecord {
  /** `re_…` */
  readonly id: string;
  readonly amountCents: number;
  /** The provider's status: `pending`, then `succeeded`, or `failed` when the bank refused it. */
  readonly status: string;
}

/**
 * Money sent from Troupe's own account to a member's payout account: what a charge brought in,
 * sent on as soon as it is paid, even before Stripe makes it available (#44); or a payout's
 * share of a project's income, from Troupe's available balance (#40).
 */
export interface NewTransfer {
  /** `acct_…`: the member's connected account. */
  readonly destination: string;
  /** In the currency the money settled in: at most what Stripe holds of it. */
  readonly amountCents: number;
  /** Lowercase: the settlement currency. */
  readonly currency: string;
  /** `ch_…`: the charge whose money it sends; left out to send from the available balance. */
  readonly sourceChargeId?: string;
  /** Groups the transfers that pay one thing, such as `cost_<id>`. */
  readonly group: string;
  /** Troupe's ids. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The same key makes the same transfer, so a retry never sends twice. */
  readonly idempotencyKey: string;
}

export interface TransferRecord {
  /** `tr_…` */
  readonly id: string;
  readonly amountCents: number;
  /** Lowercase, as the provider gives it. */
  readonly currency: string;
  /** `txn_…`: what it took from Troupe's own balance, which the ledger records. */
  readonly balanceTransactionId: string;
  /** Troupe's ids, as it was made with them. */
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: Date;
  /** What has come back of it, by Troupe or anyone else (#40). */
  readonly amountReversedCents: number;
  /**
   * Its reversals, newest first: every one when read on its own (`retrieveTransfer`), and the first
   * ten when listed or just made.
   */
  readonly reversals: readonly TransferReversalRecord[];
}

/** Money taken back from a transfer to a member's payout account (#40). */
export interface NewTransferReversal {
  /** `tr_…` */
  readonly transferId: string;
  readonly amountCents: number;
  /** Troupe's ids. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The same key takes the same money back, so a retry never takes it twice. */
  readonly idempotencyKey: string;
}

export interface TransferReversalRecord {
  /** `trr_…` */
  readonly id: string;
  readonly amountCents: number;
  /** `txn_…`: what it gave back to Troupe's own balance; null until the provider moved it. */
  readonly balanceTransactionId: string | null;
  /** Troupe's ids, as it was made with them. */
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: Date;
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
   *
   * @throws Validation `country_unsupported` when the provider won't make one in that country
   * that only receives transfers
   */
  createConnectedAccount(account: NewConnectedAccount): Promise<ConnectedAccountState>;
  /** Reads a connected account; null when the provider has none by that id. */
  retrieveConnectedAccount(accountId: string): Promise<ConnectedAccountState | null>;
  /** A link to the provider's onboarding for a connected account. Never log or keep it. */
  createOnboardingLink(accountId: string, urls: OnboardingUrls): Promise<AccountLink>;
  /**
   * A link that signs the member in to their account's dashboard. Never log or keep it. Once it
   * expired or was used, it sends them to `refreshUrl`, where the app asks for a new one.
   */
  createDashboardLink(accountId: string, refreshUrl: string): Promise<AccountLink>;
  /** What a connected account holds, by currency (#149). Never log or keep it. */
  retrieveConnectedBalance(accountId: string): Promise<ConnectedBalance>;
  /**
   * A connected account's payouts to its member's bank (#149), newest first, at most `limit`.
   * Never log or keep them.
   */
  listBankPayouts(accountId: string, limit: number): Promise<BankPayout[]>;
  /** Makes a customer on Troupe's own account, for a backer (#97). */
  createCustomer(customer: NewCustomer): Promise<{ readonly id: string }>;
  /** Opens a Checkout in setup mode for a customer: it saves a card, and charges nothing. */
  createSetupCheckout(checkout: NewSetupCheckout): Promise<SetupCheckout>;
  /** Reads a setup-mode Checkout, with the card it saved; null when the provider has none. */
  retrieveSetupCheckout(sessionId: string): Promise<SetupCheckoutState | null>;
  /**
   * Takes a saved card off its customer, so it can never be charged (#97, #98). A card already
   * taken off, or one the provider doesn't have, is no error.
   */
  detachPaymentMethod(paymentMethodId: string): Promise<void>;
  /** Makes a payment that charges a saved card without its owner, unconfirmed (#98). */
  createOffSessionPayment(payment: NewOffSessionPayment): Promise<{ readonly id: string }>;
  /**
   * Confirms a payment `createOffSessionPayment` made, which charges the card. Confirming one that
   * was confirmed already only says how it ended, so a retry never charges twice.
   */
  confirmOffSessionPayment(paymentIntentId: string, idempotencyKey: string): Promise<ChargeOutcome>;
  /**
   * Cancels a payment `createOffSessionPayment` made, unless it got further first (#99): it never
   * charges then. Gives back its status after: `canceled`, or `succeeded` or `processing` when it
   * charged, or is charging. Null when the provider has none by that id. Safe to run twice.
   */
  cancelPayment(paymentIntentId: string, idempotencyKey: string): Promise<string | null>;
  /** Opens a Checkout in payment mode: for a customer (#98), or a payer it asks for an email. */
  createPaymentCheckout(checkout: NewPaymentCheckout): Promise<PaymentCheckout>;
  /** Makes Troupe's product by its id, or brings the one made in line with `product` (#38). */
  saveProduct(product: ProductInput): Promise<void>;
  /** Makes a price for one of Troupe's products (#38). */
  createPrice(price: NewPrice): Promise<{ readonly id: string }>;
  /** Reads a payment-mode Checkout; null when the provider has none by that id. */
  retrievePaymentCheckout(sessionId: string): Promise<PaymentCheckoutState | null>;
  /**
   * Expires a Checkout now, if it is open, so that it takes nothing more. Gives back its status
   * after: `expired`, or `complete` when the payer finished first. Null when the provider has none
   * by that id.
   */
  expireCheckoutSession(sessionId: string): Promise<string | null>;
  /** Gives money back from a payment (#98, #99). */
  refundPayment(refund: NewRefund): Promise<RefundRecord>;
  /** Sends what a charge brought in to a member's payout account (#44). */
  createTransfer(transfer: NewTransfer): Promise<TransferRecord>;
  /**
   * The transfers made in a group, newest first: up to 100, more than one cost ever makes. Stripe
   * forgets an idempotency key after a day, so a retry looks here before it sends anything again.
   */
  listTransfers(group: string): Promise<TransferRecord[]>;
  /** Reads a transfer, with its reversals; null when the provider has none by that id (#40). */
  retrieveTransfer(transferId: string): Promise<TransferRecord | null>;
  /**
   * Takes money back from a transfer to a member's account (#40). Null when their account can't
   * give it back now, as when its balance is too low: what it can't, they owe the project.
   */
  reverseTransfer(reversal: NewTransferReversal): Promise<TransferReversalRecord | null>;
}
