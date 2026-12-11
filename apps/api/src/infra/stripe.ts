import Stripe from 'stripe';
import { z } from 'zod';
import { ExternalService } from '../domain/errors.js';
import type { BalanceMove } from '../domain/ledger.js';
import {
  type BankPayout,
  type ConnectedAccountState,
  type ConnectedBalance,
  isBankPayoutStatus,
  payoutCountryUnsupported,
} from '../domain/payout-accounts.js';
import type { RequestHeaders } from '../ports/identity.js';
import type {
  AccountLink,
  ChargeOutcome,
  ChargeRecord,
  NewConnectedAccount,
  NewCustomer,
  NewOffSessionPayment,
  NewPaymentCheckout,
  NewPrice,
  NewRefund,
  NewSetupCheckout,
  NewTransfer,
  NewTransferReversal,
  OnboardingUrls,
  PaymentCheckout,
  PaymentCheckoutState,
  PaymentEndpoint,
  PaymentEvent,
  PaymentList,
  PaymentRecord,
  PaymentWebhookReceipt,
  PaymentWebhooks,
  Payments,
  PlatformAccount,
  ProductInput,
  RefundRecord,
  SetupCheckout,
  SetupCheckoutState,
  TransferRecord,
  TransferReversalRecord,
} from '../ports/payments.js';

/**
 * The API version Troupe is written against: the one this version of the SDK pins. Upgrading the
 * SDK fails the type check here until the code is checked against the new version.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/** How old a signature may be when it arrives, as Stripe advises: five minutes. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

/** The header Stripe signs each delivery in. */
export const STRIPE_SIGNATURE_HEADER = 'Stripe-Signature';

/** The fields of an event Troupe reads. The rest is kept as it came, for handlers. */
const stripeEventSchema = z.looseObject({
  id: z
    .string()
    .max(255)
    .regex(/^evt_[A-Za-z0-9_]+$/),
  object: z.literal('event'),
  type: z
    .string()
    .max(255)
    .regex(/^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/),
  account: z
    .string()
    .max(255)
    .regex(/^acct_[A-Za-z0-9]+$/)
    .optional(),
  livemode: z.boolean(),
  created: z.int().positive(),
  data: z.looseObject({ object: z.looseObject({}) }),
});

/** Reads a Stripe event, from a webhook or the API; null when it isn't one Troupe can read. */
export function readStripeEvent(value: unknown): PaymentEvent | null {
  const parsed = stripeEventSchema.safeParse(value);
  if (!parsed.success) return null;
  const event = parsed.data;
  return {
    id: event.id,
    type: event.type,
    account: event.account ?? null,
    livemode: event.livemode,
    createdAt: new Date(event.created * 1_000),
    payload: event,
  };
}

/** The `whsec_…` signing secret of each endpoint; null where none is set. */
export interface StripeWebhookSecrets {
  readonly platform: string | null;
  readonly connect: string | null;
}

/**
 * Stripe's webhooks, checked with the official SDK. Checking needs only the endpoints' signing
 * secrets, never the API key, and an endpoint without one refuses every delivery.
 */
export class StripeWebhookReceiver implements PaymentWebhooks {
  readonly provider = 'stripe';
  readonly #secrets: StripeWebhookSecrets;

  constructor(secrets: StripeWebhookSecrets) {
    this.#secrets = secrets;
  }

  async receive(
    endpoint: PaymentEndpoint,
    headers: RequestHeaders,
    body: string,
    receivedAt: Date,
  ): Promise<PaymentWebhookReceipt> {
    const secret = this.#secrets[endpoint];
    if (secret === null) return { ok: false, reason: 'unconfigured' };
    const signature = headers.get(STRIPE_SIGNATURE_HEADER);
    if (signature === null) return { ok: false, reason: 'signature' };

    let parsed: unknown;
    try {
      parsed = await Stripe.webhooks.constructEventAsync(
        body,
        signature,
        secret,
        STRIPE_SIGNATURE_TOLERANCE_SECONDS,
        undefined,
        receivedAt.getTime(),
      );
    } catch (error) {
      // Only the reason is kept: the SDK's message can quote the end of the secret.
      const reason =
        error instanceof Stripe.errors.StripeSignatureVerificationError ? 'signature' : 'payload';
      return { ok: false, reason };
    }
    const event = readStripeEvent(parsed);
    // A connected account's event names its account, and the platform's never does.
    if (event === null || (event.account !== null) !== (endpoint === 'connect')) {
      return { ok: false, reason: 'payload' };
    }
    return { ok: true, event };
  }
}

/** Where API calls go instead of api.stripe.com: stripe-mock, in tests. */
export interface StripeApiAddress {
  readonly host: string;
  readonly port: number;
  readonly protocol: 'http' | 'https';
}

export interface StripePaymentsOptions {
  /** A test-mode secret key, `sk_test_…`: configuration refuses any other. */
  readonly secretKey: string;
  readonly address?: StripeApiAddress;
  /** Replaces the SDK's HTTP client, in tests. */
  readonly httpClient?: Stripe.HttpClient;
}

/**
 * Calls to Stripe with the official SDK, at the pinned API version. The SDK retries a failed
 * call twice, with the same idempotency key, and gives up on one after 20 seconds. It sends Stripe
 * no telemetry about Troupe's requests.
 */
export class StripePayments implements Payments {
  readonly provider = 'stripe';
  readonly #stripe: Stripe;
  /** Troupe's own account, read once and kept, unless reading it failed. */
  #platform: Promise<PlatformAccount> | undefined;

  constructor({ secretKey, address, httpClient }: StripePaymentsOptions) {
    this.#stripe = new Stripe(secretKey, {
      apiVersion: STRIPE_API_VERSION,
      maxNetworkRetries: 2,
      timeout: 20_000,
      telemetry: false,
      appInfo: { name: 'Troupe' },
      ...address,
      ...(httpClient === undefined ? {} : { httpClient }),
    });
  }

  async retrieveEvent(eventId: string, account: string | null): Promise<PaymentEvent | null> {
    const retrieved = await missingAsNull(() =>
      this.#stripe.events.retrieve(eventId, {}, account === null ? {} : { stripeAccount: account }),
    );
    if (retrieved === null) return null;
    const event = readStripeEvent(retrieved);
    if (event === null) {
      throw new Error(`Stripe answered with event ${eventId} in a shape Troupe cannot read.`);
    }
    return event;
  }

  async retrievePayment(paymentIntentId: string): Promise<PaymentRecord | null> {
    const intent = await missingAsNull(() =>
      this.#stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] }),
    );
    return intent === null ? null : paymentRecord(intent);
  }

  async retrieveCharge(chargeId: string): Promise<ChargeRecord | null> {
    const charge = await missingAsNull(() =>
      this.#stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] }),
    );
    if (charge === null) return null;
    const [refunds, disputes] = await Promise.all([
      this.#stripe.refunds
        .list({
          charge: chargeId,
          limit: 100,
          expand: ['data.balance_transaction', 'data.failure_balance_transaction'],
        })
        .autoPagingToArray({ limit: MAX_LISTED }),
      this.#stripe.disputes
        .list({ charge: chargeId, limit: 100 })
        .autoPagingToArray({ limit: MAX_LISTED }),
    ]).catch((error: unknown) => {
      throw stripeFailure(error);
    });
    return {
      id: charge.id,
      paymentIntentId: idOf(charge.payment_intent),
      amountCents: charge.amount,
      currency: charge.currency,
      refundedCents: charge.amount_refunded,
      payerEmail: charge.billing_details.email,
      payerCountry: charge.billing_details.address?.country ?? null,
      createdAt: fromSeconds(charge.created),
      balance: moveOf(charge.balance_transaction, `charge ${charge.id}`),
      refunds: refunds.map((refund) => ({
        id: refund.id,
        balance: moveOf(refund.balance_transaction, `refund ${refund.id}`),
        failureBalance: moveOf(refund.failure_balance_transaction ?? null, `refund ${refund.id}`),
      })),
      disputes: disputes.map((dispute) => ({
        id: dispute.id,
        status: dispute.status,
        balances: dispute.balance_transactions.map((move) => balanceMove(move)),
      })),
    };
  }

  async listPayments(since: Date, limit: number): Promise<PaymentList> {
    // One more than asked for says whether there were more.
    const intents = await this.#stripe.paymentIntents
      .list({
        created: { gte: Math.floor(since.getTime() / 1_000) },
        limit: Math.min(limit + 1, 100),
        expand: ['data.latest_charge'],
      })
      .autoPagingToArray({ limit: limit + 1 })
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return {
      payments: intents.slice(0, limit).map(paymentRecord),
      complete: intents.length <= limit,
    };
  }

  platformAccount(): Promise<PlatformAccount> {
    this.#platform ??= this.#readPlatform().catch((error: unknown) => {
      this.#platform = undefined;
      throw stripeFailure(error);
    });
    return this.#platform;
  }

  async #readPlatform(): Promise<PlatformAccount> {
    const platform = await this.#stripe.accounts.retrieveCurrent();
    if (platform.country === undefined) {
      throw new Error("Stripe answered with Troupe's own account without its country.");
    }
    const spec = await this.#stripe.countrySpecs.retrieve(platform.country);
    const country = platform.country.toUpperCase();
    const transferCountries = spec.supported_transfer_countries.map((code) => code.toUpperCase());
    return {
      country,
      transferCountries: transferCountries.includes(country)
        ? transferCountries
        : [country, ...transferCountries],
    };
  }

  /**
   * Stripe makes new connected accounts only with Accounts v2, and reads them through v1 too, in
   * the shape Troupe's statuses come from: so the account is made with v2, then read with v1.
   */
  async createConnectedAccount(account: NewConnectedAccount): Promise<ConnectedAccountState> {
    const created = await this.#stripe.v2.core.accounts
      .create(
        {
          contact_email: account.email,
          identity: { country: account.country },
          // What Stripe called an Express account: Stripe collects what it needs on its own
          // pages, the member gets its Express dashboard, and Troupe pays Stripe's fees and
          // bears losses, as that dashboard needs.
          dashboard: 'express',
          defaults: {
            responsibilities: { fees_collector: 'application', losses_collector: 'application' },
          },
          // Able only to receive Troupe's transfers.
          configuration: {
            recipient: {
              capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
            },
          },
          metadata: { troupe_user_id: account.userId },
        },
        { idempotencyKey: account.idempotencyKey },
      )
      .catch((error: unknown) => {
        // Where Stripe won't make an account only to receive transfers, as abroad: it would
        // take card payments as well, which members never do.
        if (
          error instanceof Stripe.errors.StripeError &&
          error.code === 'capability_not_available_without_other_capability'
        ) {
          throw payoutCountryUnsupported(account.country);
        }
        throw stripeFailure(error);
      });
    const state = await this.retrieveConnectedAccount(created.id);
    if (state === null) throw new Error(`Stripe made account ${created.id}, then had no such one.`);
    return state;
  }

  async retrieveConnectedAccount(accountId: string): Promise<ConnectedAccountState | null> {
    const account = await missingAsNull(() => this.#stripe.accounts.retrieve(accountId));
    return account === null ? null : connectedAccountState(account);
  }

  /** With Account Links v2, which Stripe documents for accounts made with v2. */
  async createOnboardingLink(accountId: string, urls: OnboardingUrls): Promise<AccountLink> {
    return this.#accountLink(accountId, {
      type: 'account_onboarding',
      account_onboarding: { return_url: urls.returnUrl, refresh_url: urls.refreshUrl },
    });
  }

  /** An Account Link v2 to the Express dashboard, which replaces v1's login links. */
  async createDashboardLink(accountId: string, refreshUrl: string): Promise<AccountLink> {
    return this.#accountLink(accountId, {
      type: 'account_dashboard',
      account_dashboard: { refresh_url: refreshUrl },
    });
  }

  /** Stripe's v1 Balance, on the connected account, which accounts made with v2 have too. */
  async retrieveConnectedBalance(accountId: string): Promise<ConnectedBalance> {
    const balance = await this.#stripe.balance
      .retrieve({}, { stripeAccount: accountId })
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    const amounts = (held: readonly { amount: number; currency: string }[]) =>
      held.map(({ amount, currency }) => ({ currency, amountCents: amount }));
    return { available: amounts(balance.available), pending: amounts(balance.pending) };
  }

  async listBankPayouts(accountId: string, limit: number): Promise<BankPayout[]> {
    const payouts = await this.#stripe.payouts
      .list({ limit }, { stripeAccount: accountId })
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return payouts.data.map((payout) => {
      if (!isBankPayoutStatus(payout.status)) {
        throw new Error(`Stripe answered with payout ${payout.id} in status ${payout.status}.`);
      }
      return {
        amountCents: payout.amount,
        currency: payout.currency,
        status: payout.status,
        arrivalDate: fromSeconds(payout.arrival_date),
        createdAt: fromSeconds(payout.created),
      };
    });
  }

  async #accountLink(
    accountId: string,
    useCase: Stripe.V2.Core.AccountLinkCreateParams.UseCase,
  ): Promise<AccountLink> {
    const link = await this.#stripe.v2.core.accountLinks
      .create({ account: accountId, use_case: useCase })
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return { url: link.url, expiresAt: new Date(link.expires_at) };
  }

  async createCustomer(customer: NewCustomer): Promise<{ readonly id: string }> {
    const created = await this.#stripe.customers
      .create(
        { email: customer.email, metadata: { ...customer.metadata } },
        { idempotencyKey: customer.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return { id: created.id };
  }

  async createSetupCheckout(checkout: NewSetupCheckout): Promise<SetupCheckout> {
    const session = await this.#stripe.checkout.sessions
      .create(
        {
          mode: 'setup',
          customer: checkout.customerId,
          currency: checkout.currency,
          // Cards only: a card saved here can be charged later without its owner (#98).
          allowed_payment_method_types: ['card'],
          success_url: checkout.successUrl,
          cancel_url: checkout.cancelUrl,
          expires_at: Math.floor(checkout.expiresAt.getTime() / 1_000),
          metadata: { ...checkout.metadata },
          setup_intent_data: { metadata: { ...checkout.metadata } },
        },
        { idempotencyKey: checkout.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    if (session.url === null) {
      throw new Error(`Stripe answered with Checkout ${session.id} without its page.`);
    }
    return { id: session.id, url: session.url, expiresAt: fromSeconds(session.expires_at) };
  }

  async retrieveSetupCheckout(sessionId: string): Promise<SetupCheckoutState | null> {
    const session = await missingAsNull(() =>
      this.#stripe.checkout.sessions.retrieve(sessionId, { expand: ['setup_intent'] }),
    );
    if (session === null) return null;
    const intent = session.setup_intent;
    const saved = intent !== null && typeof intent !== 'string' && intent.status === 'succeeded';
    return {
      id: session.id,
      status: session.status ?? 'open',
      customerId: idOf(session.customer),
      metadata: session.metadata ?? {},
      setupIntentId: idOf(intent),
      paymentMethodId: saved ? idOf(intent.payment_method) : null,
    };
  }

  async detachPaymentMethod(paymentMethodId: string): Promise<void> {
    const method = await missingAsNull(() => this.#stripe.paymentMethods.retrieve(paymentMethodId));
    // Gone, or on no customer: it can't be charged already.
    if (method === null || method.customer === null) return;
    await this.#stripe.paymentMethods.detach(paymentMethodId).catch((error: unknown) => {
      throw stripeFailure(error);
    });
  }

  async createOffSessionPayment(payment: NewOffSessionPayment): Promise<{ readonly id: string }> {
    const intent = await this.#stripe.paymentIntents
      .create(
        {
          amount: payment.amountCents,
          currency: payment.currency,
          customer: payment.customerId,
          payment_method: payment.paymentMethodId,
          allowed_payment_method_types: ['card'],
          description: payment.description,
          metadata: { ...payment.metadata },
        },
        { idempotencyKey: payment.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return { id: intent.id };
  }

  async confirmOffSessionPayment(
    paymentIntentId: string,
    idempotencyKey: string,
  ): Promise<ChargeOutcome> {
    try {
      const intent = await this.#stripe.paymentIntents.confirm(
        paymentIntentId,
        { off_session: true },
        { idempotencyKey },
      );
      return chargeOutcome(intent);
    } catch (error) {
      // Declined, or the bank wants the card's owner: Stripe's code says which, never the card.
      if (error instanceof Stripe.errors.StripeCardError) {
        return { status: 'failed', code: error.code ?? 'card_error' };
      }
      // Confirmed before, by an attempt whose answer was lost: read how it ended.
      if (
        error instanceof Stripe.errors.StripeInvalidRequestError &&
        error.code === 'payment_intent_unexpected_state'
      ) {
        const intent = await this.#stripe.paymentIntents
          .retrieve(paymentIntentId)
          .catch((again: unknown) => {
            throw stripeFailure(again);
          });
        return chargeOutcome(intent);
      }
      throw stripeFailure(error);
    }
  }

  async cancelPayment(paymentIntentId: string, idempotencyKey: string): Promise<string | null> {
    const intents = this.#stripe.paymentIntents;
    try {
      const intent = await intents.cancel(
        paymentIntentId,
        { cancellation_reason: 'abandoned' },
        { idempotencyKey },
      );
      return intent.status;
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw stripeFailure(error);
      // Only a payment that hasn't charged cancels: read how it stands, if Stripe has it.
      const intent = await missingAsNull(() => intents.retrieve(paymentIntentId));
      return intent?.status ?? null;
    }
  }

  async createPaymentCheckout(checkout: NewPaymentCheckout): Promise<PaymentCheckout> {
    const session = await this.#stripe.checkout.sessions
      .create(
        {
          mode: 'payment',
          ...(checkout.customerId === null ? {} : { customer: checkout.customerId }),
          allowed_payment_method_types: ['card'],
          line_items: [
            checkout.priceId === undefined
              ? {
                  quantity: 1,
                  price_data: {
                    currency: checkout.currency,
                    unit_amount: checkout.amountCents,
                    product_data: { name: checkout.description },
                  },
                }
              : { quantity: checkout.quantity ?? 1, price: checkout.priceId },
          ],
          success_url: checkout.successUrl,
          cancel_url: checkout.cancelUrl,
          expires_at: Math.floor(checkout.expiresAt.getTime() / 1_000),
          metadata: { ...checkout.metadata },
          payment_intent_data: {
            description: checkout.description,
            metadata: { ...checkout.paymentMetadata },
            ...(checkout.transferGroup === undefined
              ? {}
              : { transfer_group: checkout.transferGroup }),
          },
        },
        { idempotencyKey: checkout.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    if (session.url === null) {
      throw new Error(`Stripe answered with Checkout ${session.id} without its page.`);
    }
    return { id: session.id, url: session.url, expiresAt: fromSeconds(session.expires_at) };
  }

  async saveProduct(product: ProductInput): Promise<void> {
    const rename = () => this.#stripe.products.update(product.id, { name: product.name });
    if ((await missingAsNull(rename)) !== null) return;
    try {
      await this.#stripe.products.create({
        id: product.id,
        name: product.name,
        metadata: { ...product.metadata },
      });
    } catch (error) {
      // Another attempt made it meanwhile: bring its name in line instead.
      if (
        !(error instanceof Stripe.errors.StripeInvalidRequestError) ||
        error.code !== 'resource_already_exists'
      ) {
        throw stripeFailure(error);
      }
      await rename().catch((failure: unknown) => {
        throw stripeFailure(failure);
      });
    }
  }

  async createPrice(price: NewPrice): Promise<{ readonly id: string }> {
    const made = await this.#stripe.prices
      .create(
        {
          product: price.productId,
          currency: price.currency,
          unit_amount: price.amountCents,
          metadata: { ...price.metadata },
        },
        { idempotencyKey: price.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return { id: made.id };
  }

  async retrievePaymentCheckout(sessionId: string): Promise<PaymentCheckoutState | null> {
    const session = await missingAsNull(() => this.#stripe.checkout.sessions.retrieve(sessionId));
    if (session === null) return null;
    return {
      id: session.id,
      status: session.status ?? 'open',
      paymentStatus: session.payment_status,
      paymentIntentId: idOf(session.payment_intent),
      metadata: session.metadata ?? {},
      url: session.status === 'open' ? session.url : null,
      expiresAt: fromSeconds(session.expires_at),
    };
  }

  async expireCheckoutSession(sessionId: string): Promise<string | null> {
    const sessions = this.#stripe.checkout.sessions;
    const session = await missingAsNull(() => sessions.retrieve(sessionId));
    if (session === null) return null;
    if (session.status !== 'open') return session.status ?? 'open';
    try {
      return (await sessions.expire(sessionId)).status ?? 'expired';
    } catch (error) {
      // Only an open Checkout expires: the payer finished it meanwhile.
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw stripeFailure(error);
      const now = await missingAsNull(() => sessions.retrieve(sessionId));
      return now?.status ?? null;
    }
  }

  async refundPayment(refund: NewRefund): Promise<RefundRecord> {
    const made = await this.#stripe.refunds
      .create(
        {
          payment_intent: refund.paymentIntentId,
          amount: refund.amountCents,
          metadata: { ...refund.metadata },
        },
        { idempotencyKey: refund.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return { id: made.id, amountCents: made.amount, status: made.status ?? 'pending' };
  }

  async createTransfer(transfer: NewTransfer): Promise<TransferRecord> {
    const made = await this.#stripe.transfers
      .create(
        {
          destination: transfer.destination,
          amount: transfer.amountCents,
          currency: transfer.currency,
          // Sent as soon as the charge is paid: the money reaches the member when Stripe makes it
          // available, instead of waiting for Troupe's own balance (#44). A payout's transfer
          // pays out many charges at once, from the available balance (#40).
          ...(transfer.sourceChargeId === undefined
            ? {}
            : { source_transaction: transfer.sourceChargeId }),
          transfer_group: transfer.group,
          metadata: { ...transfer.metadata },
        },
        { idempotencyKey: transfer.idempotencyKey },
      )
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return transferRecord(made);
  }

  async listTransfers(group: string): Promise<TransferRecord[]> {
    const listed = await this.#stripe.transfers
      .list({ transfer_group: group, limit: 100 })
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return listed.data.map(transferRecord);
  }

  async retrieveTransfer(transferId: string): Promise<TransferRecord | null> {
    const transfer = await missingAsNull(() => this.#stripe.transfers.retrieve(transferId));
    if (transfer === null) return null;
    if (!transfer.reversals.has_more) return transferRecord(transfer);
    // Stripe answers with the first ten: a payout's transfer gives back once for each refund of
    // income it paid out, which can be more.
    const reversals = await this.#stripe.transfers
      .listReversals(transferId, { limit: 100 })
      .autoPagingToArray({ limit: MAX_LISTED })
      .catch((error: unknown) => {
        throw stripeFailure(error);
      });
    return transferRecord({
      ...transfer,
      reversals: { ...transfer.reversals, data: reversals, has_more: false },
    });
  }

  async reverseTransfer(reversal: NewTransferReversal): Promise<TransferReversalRecord | null> {
    try {
      const made = await this.#stripe.transfers.createReversal(
        reversal.transferId,
        { amount: reversal.amountCents, metadata: { ...reversal.metadata } },
        { idempotencyKey: reversal.idempotencyKey },
      );
      return reversalRecord(made);
    } catch (error) {
      // The member's account holds too little to give it back: they owe it instead.
      if (
        error instanceof Stripe.errors.StripeError &&
        (error.code === 'balance_insufficient' || error.code === 'insufficient_funds')
      ) {
        return null;
      }
      throw stripeFailure(error);
    }
  }
}

/** A transfer reversal as Troupe reads it. */
function reversalRecord(reversal: Stripe.TransferReversal): TransferReversalRecord {
  return {
    id: reversal.id,
    amountCents: reversal.amount,
    balanceTransactionId: idOf(reversal.balance_transaction),
    metadata: { ...reversal.metadata },
    createdAt: fromSeconds(reversal.created),
  };
}

/** A transfer as Troupe reads it: what it took from Troupe's own balance included. */
function transferRecord(transfer: Stripe.Transfer): TransferRecord {
  const balanceTransactionId = idOf(transfer.balance_transaction);
  if (balanceTransactionId === null) {
    const message = `Stripe made transfer ${transfer.id} without a balance transaction.`;
    throw new ExternalService('stripe', 'stripe_failed', message);
  }
  return {
    id: transfer.id,
    amountCents: transfer.amount,
    currency: transfer.currency,
    balanceTransactionId,
    metadata: { ...transfer.metadata },
    createdAt: new Date(transfer.created * 1000),
    amountReversedCents: transfer.amount_reversed,
    reversals: transfer.reversals.data.map(reversalRecord),
  };
}

/** How a confirmed payment stands, as Troupe reads it. */
function chargeOutcome(intent: Stripe.PaymentIntent): ChargeOutcome {
  switch (intent.status) {
    case 'succeeded':
      return { status: 'succeeded' };
    case 'processing':
    case 'requires_confirmation':
    case 'requires_capture':
      return { status: 'processing' };
    // Off its session, the bank wants the payer to confirm: they pay through Checkout instead.
    case 'requires_action':
      return {
        status: 'failed',
        code: intent.last_payment_error?.code ?? 'authentication_required',
      };
    case 'requires_payment_method':
    case 'canceled':
      return { status: 'failed', code: intent.last_payment_error?.code ?? 'card_error' };
    // A status Stripe added since: its webhook says how the payment ends.
    default:
      return { status: 'processing' };
  }
}

/** A connected account as Troupe reads it: its status, and what Stripe still needs. */
function connectedAccountState(account: Stripe.Account): ConnectedAccountState {
  if (account.country === undefined) {
    throw new Error(`Stripe answered with account ${account.id} without its country.`);
  }
  const requirements = account.requirements;
  return {
    id: account.id,
    country: account.country,
    transfers: account.capabilities?.transfers ?? null,
    payoutsEnabled: account.payouts_enabled,
    detailsSubmitted: account.details_submitted,
    requirementsDue: [...(requirements?.currently_due ?? []), ...(requirements?.past_due ?? [])],
    disabledReason: requirements?.disabled_reason ?? null,
  };
}

/**
 * The most refunds or disputes of one charge, or reversals of one transfer, Troupe reads: far more
 * than one ever has.
 */
const MAX_LISTED = 1_000;

/**
 * Stripe's failure as Troupe reports it: an `ExternalService` error naming its type, its code and
 * the request's id, which finds the rest in Stripe's request logs. Never Stripe's message: it can
 * quote the end of the key, or another member's ids.
 */
export function stripeFailure(error: unknown): unknown {
  if (!(error instanceof Stripe.errors.StripeError)) return error;
  const code = error.code === undefined ? '' : ` (${error.code})`;
  const request = error.requestId === undefined ? '' : `, request ${error.requestId}`;
  return new ExternalService(
    'stripe',
    'stripe_failed',
    `Stripe failed: ${error.type}${code}${request}.`,
  );
}

/** Stripe's answer, or null when it has no such object. Any other failure throws. */
async function missingAsNull<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch (error) {
    if (
      error instanceof Stripe.errors.StripeInvalidRequestError &&
      error.code === 'resource_missing'
    ) {
      return null;
    }
    throw stripeFailure(error);
  }
}

function fromSeconds(seconds: number): Date {
  return new Date(seconds * 1_000);
}

/** The id of a field Stripe gives as an id or, expanded, as the object. */
function idOf(value: string | { readonly id: string } | null): string | null {
  return value === null || typeof value === 'string' ? value : value.id;
}

function balanceMove(move: Stripe.BalanceTransaction): BalanceMove {
  return {
    id: move.id,
    amountCents: move.amount,
    feeCents: move.fee,
    netCents: move.net,
    currency: move.currency,
    createdAt: fromSeconds(move.created),
  };
}

/** A balance transaction Troupe asked Stripe to expand; null when there is none yet. */
function moveOf(value: string | Stripe.BalanceTransaction | null, of: string): BalanceMove | null {
  if (value === null) return null;
  if (typeof value === 'string') {
    throw new Error(`Stripe answered with the balance transaction of ${of} unexpanded.`);
  }
  return balanceMove(value);
}

function paymentRecord(intent: Stripe.PaymentIntent): PaymentRecord {
  const charge = intent.latest_charge;
  if (typeof charge === 'string') {
    throw new Error(`Stripe answered with the latest charge of ${intent.id} unexpanded.`);
  }
  return {
    id: intent.id,
    status: intent.status,
    amountCents: intent.amount_received,
    currency: intent.currency,
    metadata: intent.metadata,
    createdAt: fromSeconds(intent.created),
    failureCode: intent.last_payment_error?.code ?? null,
    charge:
      charge === null
        ? null
        : { id: charge.id, refundedCents: charge.amount_refunded, disputed: charge.disputed },
  };
}
