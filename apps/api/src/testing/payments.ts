import type { BalanceMove } from '../domain/ledger.js';
import {
  type BankPayout,
  type BankPayoutStatus,
  type ConnectedAccountState,
  type ConnectedBalance,
  type CurrencyAmount,
  payoutCountryUnsupported,
} from '../domain/payout-accounts.js';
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
  PaymentEvent,
  PaymentList,
  PaymentRecord,
  Payments,
  PlatformAccount,
  ProductInput,
  RefundRecord,
  SetupCheckout,
  SetupCheckoutState,
  TransferRecord,
  TransferReversalRecord,
} from '../ports/payments.js';

/** A transfer as the fake keeps it: as made, with its reversals, newest first. */
export type FakeTransfer = NewTransfer &
  Omit<TransferRecord, 'amountReversedCents' | 'reversals'> & {
    reversals: TransferReversalRecord[];
  };

/** A payment as a test makes it, with what the test leaves out filled in. */
export interface FakePaymentInput {
  readonly id?: string;
  readonly chargeId?: string;
  readonly amountCents: number;
  readonly currency?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly status?: string;
  readonly createdAt?: Date;
  readonly payerEmail?: string | null;
  readonly payerCountry?: string | null;
  /**
   * Stripe's fee, settled when the payment is made; null leaves the charge unsettled. Defaults to
   * Stripe's US card price, 2.9% and 30 cents.
   */
  readonly feeCents?: number | null;
  /** Settles it converted into this currency and amount instead. */
  readonly settledAs?: { readonly currency: string; readonly amountCents: number };
}

interface FakeRefund {
  id: string;
  amountCents: number;
  balance: BalanceMove | null;
  failureBalance: BalanceMove | null;
}

interface FakeDispute {
  id: string;
  status: string;
  balances: BalanceMove[];
}

interface FakeCharge {
  id: string;
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  payerEmail: string | null;
  payerCountry: string | null;
  createdAt: Date;
  balance: BalanceMove | null;
  refunds: FakeRefund[];
  disputes: FakeDispute[];
}

/** A payment that charges a saved card (#98), as the fake keeps it before and after it charges. */
export interface FakeOffSessionPayment extends NewOffSessionPayment {
  readonly id: string;
  /**
   * `requires_confirmation`, then `succeeded`, `processing` or `requires_payment_method`; or
   * `canceled` (#99).
   */
  readonly status: string;
  readonly failureCode: string | null;
}

/** A payment-mode Checkout (#98), with what it was opened with. */
export interface FakePaymentCheckout extends PaymentCheckoutState {
  readonly url: string;
  readonly customerId: string | null;
  readonly amountCents: number;
  readonly currency: string;
  readonly description: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly expiresAt: Date;
  readonly paymentMetadata: Readonly<Record<string, string>>;
  readonly transferGroup: string | null;
  /** The price it sells (#38); null for one line at its amount. */
  readonly priceId: string | null;
  /** How many of the price it sells (#147); `amountCents` is what they cost in all. */
  readonly quantity: number;
}

/** One of Troupe's products (#38), as last saved. */
export interface FakeProduct {
  readonly id: string;
  readonly name: string;
  readonly metadata: Readonly<Record<string, string>>;
}

/** A price (#38), as made: prices never change. */
export interface FakePrice {
  readonly id: string;
  readonly productId: string;
  readonly currency: string;
  readonly amountCents: number;
  readonly metadata: Readonly<Record<string, string>>;
}

/** A connected account as the fake keeps it: Stripe's state, and what it was made with. */
export interface FakeConnectedAccount extends ConnectedAccountState {
  readonly userId: string;
  readonly email: string;
  readonly idempotencyKey: string;
}

/** A customer the fake made for a backer (#97), with what it was made with. */
export interface FakeCustomer {
  readonly id: string;
  readonly email: string;
  readonly metadata: Readonly<Record<string, string>>;
}

/** A setup-mode Checkout as the fake keeps it: Stripe's state, and what it was opened with. */
export interface FakeCheckout extends SetupCheckoutState {
  readonly url: string;
  readonly currency: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly expiresAt: Date;
}

/** What Stripe asks of a new account before it can take transfers. */
export const NEW_ACCOUNT_REQUIREMENTS = [
  'business_type',
  'external_account',
  'tos_acceptance.date',
];

/** Stripe's fee on a US card payment: 2.9% and 30 cents. */
export function cardFee(amountCents: number): number {
  return Math.round(amountCents * 0.029) + 30;
}

/**
 * The payment provider in tests: it makes no call to Stripe, and answers from what the test put
 * in it. Payments, refunds and disputes move money as Stripe's do, each with its own balance
 * transaction.
 */
export class FakePayments implements Payments {
  readonly provider = 'fake';
  /** The events the provider keeps, by id, as `retrieveEvent` reads them back. */
  readonly events = new Map<string, PaymentEvent>();
  /** What `retrieveEvent` was asked for, in order. */
  readonly retrieved: { readonly eventId: string; readonly account: string | null }[] = [];
  /** Every call, in order, such as `retrieveCharge ch_test_1`. */
  readonly calls: string[] = [];
  /** When set, every call fails with it, as when Stripe can't be reached. */
  failing: Error | null = null;
  /** Troupe's own account: in the US, and able to pay members in these countries. */
  platform: PlatformAccount = { country: 'US', transferCountries: ['US', 'CA', 'GB', 'FR', 'MX'] };
  /**
   * Countries Stripe can transfer to but won't make an account in that only receives transfers,
   * as for members abroad on Accounts v2: making one there is `country_unsupported`.
   */
  readonly refusedCountries = new Set<string>();
  /** When the links it hands out expire. */
  linksExpireAt = new Date('2026-12-09T10:05:00.000Z');
  readonly #payments = new Map<string, Omit<PaymentRecord, 'charge'> & { chargeId: string }>();
  readonly #charges = new Map<string, FakeCharge>();
  readonly #accounts = new Map<string, FakeConnectedAccount>();
  /** The account each idempotency key made. */
  readonly #accountKeys = new Map<string, string>();
  /** Backers' customers (#97), by id. */
  readonly customers = new Map<string, FakeCustomer>();
  /** Setup-mode Checkouts, by id. */
  readonly checkouts = new Map<string, FakeCheckout>();
  /** Saved cards, by id, with the customer each is on: null once taken off. */
  readonly cards = new Map<string, { readonly customerId: string | null }>();
  /**
   * How charging a saved card without its owner ends, by card (#98): each succeeds unless a test
   * says it is declined, wants its owner, or waits on the bank.
   */
  readonly cardOutcomes = new Map<string, ChargeOutcome>();
  /**
   * Cards whose payments Stripe makes, then fails to confirm, as when it goes down in between: the
   * pledge stays charging, with a payment that can still be cancelled (#99).
   */
  readonly unconfirmable = new Set<string>();
  /** Payments that charge a saved card, by id, as made and as they stand. */
  readonly offSessionPayments = new Map<string, FakeOffSessionPayment>();
  /** Payment-mode Checkouts, by id. */
  readonly paymentCheckouts = new Map<string, FakePaymentCheckout>();
  /** Troupe's products (#38), by id. */
  readonly products = new Map<string, FakeProduct>();
  /** Prices (#38), by id. */
  readonly prices = new Map<string, FakePrice>();
  /**
   * Calls, by name such as `createPrice`, whose next answer never reaches Troupe: Stripe does what
   * it was asked, then the call fails, as when the connection drops on the way back.
   */
  readonly lostAnswers = new Set<string>();
  /** Transfers to members' payout accounts (#44, #40), by id, as made. */
  readonly transfers = new Map<string, FakeTransfer>();
  /** Payouts from connected accounts to their members' banks (#149), by account. */
  readonly bankPayouts = new Map<string, BankPayout[]>();
  /** What came in to a connected account but isn't available yet (#149), by account. */
  readonly pendingBalances = new Map<string, CurrencyAmount[]>();
  /**
   * When set, a transfer from the available balance (#40) fails, as Stripe's does while the
   * money it pays out isn't available yet.
   */
  balanceShort = false;
  /** Connected accounts that hold too little to give money back from a transfer (#40). */
  readonly cantGiveBack = new Set<string>();
  /** What confirming each payment answered, by idempotency key. */
  readonly #confirmed = new Map<string, ChargeOutcome>();
  /** The customer, or the Checkout, each idempotency key made. */
  readonly #objectKeys = new Map<string, string>();
  #counter = 0;

  #next(prefix: string): string {
    this.#counter += 1;
    return `${prefix}_test_${this.#counter}`;
  }

  #call(name: string): void {
    this.calls.push(name);
    if (this.failing !== null) throw this.failing;
  }

  /** Fails, once, after the work is done, when a test lost `method`'s next answer. */
  #answer(method: string): void {
    if (this.lostAnswers.delete(method)) {
      throw new Error(`Stripe's answer to ${method} never came back.`);
    }
  }

  #move(currency: string, amountCents: number, feeCents: number, at: Date): BalanceMove {
    return {
      id: this.#next('txn'),
      amountCents,
      feeCents,
      netCents: amountCents - feeCents,
      currency,
      createdAt: at,
    };
  }

  #charge(chargeId: string): FakeCharge {
    const charge = this.#charges.get(chargeId);
    if (charge === undefined) throw new Error(`The fake has no charge ${chargeId}.`);
    return charge;
  }

  /** Makes a payment on Troupe's own account, settled unless `feeCents` is null. */
  pay(input: FakePaymentInput): PaymentRecord {
    const id = input.id ?? this.#next('pi');
    const chargeId = input.chargeId ?? this.#next('ch');
    const currency = input.currency ?? 'usd';
    const createdAt = input.createdAt ?? new Date('2026-12-09T10:00:00.000Z');
    this.#payments.set(id, {
      id,
      chargeId,
      status: input.status ?? 'succeeded',
      amountCents: input.amountCents,
      currency,
      metadata: input.metadata ?? {},
      createdAt,
      failureCode: null,
    });
    this.#charges.set(chargeId, {
      id: chargeId,
      paymentIntentId: id,
      amountCents: input.amountCents,
      currency,
      payerEmail: input.payerEmail === undefined ? 'backer@example.com' : input.payerEmail,
      payerCountry: input.payerCountry === undefined ? 'CA' : input.payerCountry,
      createdAt,
      balance: null,
      refunds: [],
      disputes: [],
    });
    const feeCents = input.feeCents === undefined ? cardFee(input.amountCents) : input.feeCents;
    if (feeCents !== null) this.settle(chargeId, feeCents, input.settledAs);
    return this.#record(id)!;
  }

  /** Settles a charge: Stripe moves its money into Troupe's balance, less `feeCents`. */
  settle(
    chargeId: string,
    feeCents: number,
    settledAs?: { readonly currency: string; readonly amountCents: number },
  ): BalanceMove {
    const charge = this.#charge(chargeId);
    charge.balance = this.#move(
      settledAs?.currency ?? charge.currency,
      settledAs?.amountCents ?? charge.amountCents,
      feeCents,
      charge.createdAt,
    );
    return charge.balance;
  }

  /** Refunds part or all of a charge. Stripe keeps the charge's fee unless `feeCents` says. */
  refund(
    chargeId: string,
    amountCents: number,
    options: { readonly feeCents?: number; readonly at?: Date; readonly moved?: boolean } = {},
  ): string {
    const charge = this.#charge(chargeId);
    const at = options.at ?? new Date(charge.createdAt.getTime() + 60_000);
    const refund: FakeRefund = {
      id: this.#next('re'),
      amountCents,
      balance:
        options.moved === false
          ? null
          : this.#move(charge.currency, -amountCents, options.feeCents ?? 0, at),
      failureBalance: null,
    };
    charge.refunds.push(refund);
    return refund.id;
  }

  /** A refund that failed after its money left: Stripe puts the money back. */
  failRefund(chargeId: string, refundId: string, at?: Date): void {
    const charge = this.#charge(chargeId);
    const refund = charge.refunds.find(({ id }) => id === refundId);
    if (refund === undefined) throw new Error(`The fake has no refund ${refundId}.`);
    refund.failureBalance = this.#move(
      charge.currency,
      refund.amountCents,
      0,
      at ?? new Date(charge.createdAt.getTime() + 120_000),
    );
  }

  /**
   * Disputes a charge: Stripe withdraws its amount and charges `feeCents` (15 dollars, unless
   * said), and the dispute waits for a response.
   */
  dispute(chargeId: string, options: { readonly feeCents?: number; readonly at?: Date } = {}) {
    const charge = this.#charge(chargeId);
    const at = options.at ?? new Date(charge.createdAt.getTime() + 180_000);
    const dispute: FakeDispute = {
      id: this.#next('du'),
      status: 'needs_response',
      balances: [this.#move(charge.currency, -charge.amountCents, options.feeCents ?? 1_500, at)],
    };
    charge.disputes.push(dispute);
    return dispute.id;
  }

  /** Closes a dispute. Won, Stripe reinstates the amount withdrawn, and keeps its fee. */
  closeDispute(chargeId: string, disputeId: string, status: 'won' | 'lost', at?: Date): void {
    const charge = this.#charge(chargeId);
    const dispute = charge.disputes.find(({ id }) => id === disputeId);
    if (dispute === undefined) throw new Error(`The fake has no dispute ${disputeId}.`);
    dispute.status = status;
    if (status === 'won') {
      const when = at ?? new Date(charge.createdAt.getTime() + 240_000);
      dispute.balances.push(this.#move(charge.currency, charge.amountCents, 0, when));
    }
  }

  /** The charge's money moves, as Stripe would answer them now. */
  #chargeRecord(charge: FakeCharge): ChargeRecord {
    return {
      id: charge.id,
      paymentIntentId: charge.paymentIntentId,
      amountCents: charge.amountCents,
      currency: charge.currency,
      refundedCents: refunded(charge),
      payerEmail: charge.payerEmail,
      payerCountry: charge.payerCountry,
      createdAt: charge.createdAt,
      balance: charge.balance,
      refunds: charge.refunds.map(({ id, balance, failureBalance }) => ({
        id,
        balance,
        failureBalance,
      })),
      disputes: charge.disputes.map(({ id, status, balances }) => ({
        id,
        status,
        balances: [...balances],
      })),
    };
  }

  #record(paymentIntentId: string): PaymentRecord | null {
    const payment = this.#payments.get(paymentIntentId);
    if (payment === undefined) return null;
    const { chargeId, ...rest } = payment;
    const charge = this.#charge(chargeId);
    return {
      ...rest,
      charge: {
        id: chargeId,
        refundedCents: refunded(charge),
        disputed: charge.disputes.length > 0,
      },
    };
  }

  retrieveEvent(eventId: string, account: string | null): Promise<PaymentEvent | null> {
    this.retrieved.push({ eventId, account });
    const event = this.events.get(eventId);
    // An event is found only where it happened: on the platform, or on its connected account.
    return Promise.resolve(event !== undefined && event.account === account ? event : null);
  }

  retrievePayment(paymentIntentId: string): Promise<PaymentRecord | null> {
    return Promise.resolve().then(() => {
      this.#call(`retrievePayment ${paymentIntentId}`);
      const charged = this.#record(paymentIntentId);
      if (charged !== null) return charged;
      const payment = this.offSessionPayments.get(paymentIntentId);
      if (payment === undefined) return null;
      return {
        id: payment.id,
        status: payment.status,
        // Nothing received until it succeeds, when it is a charged payment like any other.
        amountCents: 0,
        currency: payment.currency,
        metadata: payment.metadata,
        createdAt: new Date('2026-12-09T10:00:00.000Z'),
        failureCode: payment.failureCode,
        charge: null,
      };
    });
  }

  retrieveCharge(chargeId: string): Promise<ChargeRecord | null> {
    return Promise.resolve().then(() => {
      this.#call(`retrieveCharge ${chargeId}`);
      const charge = this.#charges.get(chargeId);
      return charge === undefined ? null : this.#chargeRecord(charge);
    });
  }

  listPayments(since: Date, limit: number): Promise<PaymentList> {
    return Promise.resolve().then(() => {
      this.#call('listPayments');
      const all = [...this.#payments.keys()]
        .map((id) => this.#record(id)!)
        .filter((payment) => payment.createdAt >= since)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return { payments: all.slice(0, limit), complete: all.length <= limit };
    });
  }

  /** A connected account as the fake has it, with what it was made with. */
  connectedAccount(accountId: string): FakeConnectedAccount {
    const account = this.#accounts.get(accountId);
    if (account === undefined) throw new Error(`The fake has no account ${accountId}.`);
    return account;
  }

  /** Changes a connected account, as Stripe does while the member onboards. */
  updateAccount(accountId: string, changes: Partial<ConnectedAccountState>): void {
    this.#accounts.set(accountId, { ...this.connectedAccount(accountId), ...changes });
  }

  /** The member finishes onboarding, and Stripe turns transfers and payouts on. */
  completeOnboarding(accountId: string): void {
    this.updateAccount(accountId, {
      detailsSubmitted: true,
      transfers: 'active',
      payoutsEnabled: true,
      requirementsDue: [],
      disabledReason: null,
    });
  }

  platformAccount(): Promise<PlatformAccount> {
    return Promise.resolve().then(() => {
      this.#call('platformAccount');
      return this.platform;
    });
  }

  createConnectedAccount(input: NewConnectedAccount): Promise<ConnectedAccountState> {
    return Promise.resolve().then(() => {
      this.#call(`createConnectedAccount ${input.country}`);
      if (this.refusedCountries.has(input.country)) throw payoutCountryUnsupported(input.country);
      // As Stripe does with an idempotency key it has seen: the first answer, again.
      const made = this.#accountKeys.get(input.idempotencyKey);
      if (made !== undefined) return state(this.connectedAccount(made));
      this.#counter += 1;
      const id = `acct_test${this.#counter}`;
      this.#accounts.set(id, {
        id,
        country: input.country,
        transfers: 'inactive',
        payoutsEnabled: false,
        detailsSubmitted: false,
        requirementsDue: NEW_ACCOUNT_REQUIREMENTS,
        disabledReason: 'requirements.past_due',
        userId: input.userId,
        email: input.email,
        idempotencyKey: input.idempotencyKey,
      });
      this.#accountKeys.set(input.idempotencyKey, id);
      return state(this.connectedAccount(id));
    });
  }

  retrieveConnectedAccount(accountId: string): Promise<ConnectedAccountState | null> {
    return Promise.resolve().then(() => {
      this.#call(`retrieveConnectedAccount ${accountId}`);
      const account = this.#accounts.get(accountId);
      return account === undefined ? null : state(account);
    });
  }

  createOnboardingLink(accountId: string, urls: OnboardingUrls): Promise<AccountLink> {
    return Promise.resolve().then(() => {
      this.#call(`createOnboardingLink ${accountId}`);
      this.connectedAccount(accountId);
      const back = encodeURIComponent(urls.returnUrl);
      return {
        url: `https://connect.stripe.test/setup/${accountId}?back=${back}`,
        expiresAt: this.linksExpireAt,
      };
    });
  }

  createDashboardLink(accountId: string, refreshUrl: string): Promise<AccountLink> {
    return Promise.resolve().then(() => {
      this.#call(`createDashboardLink ${accountId}`);
      // Stripe refuses a dashboard to an account that hasn't finished onboarding.
      if (!this.connectedAccount(accountId).detailsSubmitted) {
        throw new Error(`Account ${accountId} hasn't finished onboarding.`);
      }
      const refresh = encodeURIComponent(refreshUrl);
      return {
        url: `https://connect.stripe.test/express/${accountId}?refresh=${refresh}`,
        expiresAt: this.linksExpireAt,
      };
    });
  }

  /**
   * What a connected account holds (#149): Troupe's transfers to it, less what was reversed and
   * what Stripe paid out to the bank, unless that failed or was cancelled; and what a test put in
   * `pendingBalances`.
   */
  retrieveConnectedBalance(accountId: string): Promise<ConnectedBalance> {
    return Promise.resolve().then(() => {
      this.#call(`retrieveConnectedBalance ${accountId}`);
      this.connectedAccount(accountId);
      const available = new Map<string, number>();
      const add = (currency: string, cents: number) => {
        available.set(currency, (available.get(currency) ?? 0) + cents);
      };
      for (const transfer of this.transfers.values()) {
        if (transfer.destination !== accountId) continue;
        const reversed = transfer.reversals.reduce(
          (total, { amountCents }) => total + amountCents,
          0,
        );
        add(transfer.currency, transfer.amountCents - reversed);
      }
      for (const payout of this.bankPayouts.get(accountId) ?? []) {
        if (payout.status !== 'failed' && payout.status !== 'canceled') {
          add(payout.currency, -payout.amountCents);
        }
      }
      return {
        available: [...available].map(([currency, amountCents]) => ({ currency, amountCents })),
        pending: [...(this.pendingBalances.get(accountId) ?? [])],
      };
    });
  }

  listBankPayouts(accountId: string, limit: number): Promise<BankPayout[]> {
    return Promise.resolve().then(() => {
      this.#call(`listBankPayouts ${accountId}`);
      this.connectedAccount(accountId);
      return [...(this.bankPayouts.get(accountId) ?? [])]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit);
    });
  }

  /**
   * Stripe pays out of a connected account to its member's bank (#149), as it does on its own
   * schedule: what it pays leaves the account's balance unless it fails or is cancelled.
   */
  payOutToBank(
    accountId: string,
    payout: {
      readonly amountCents: number;
      readonly currency?: string;
      readonly status?: BankPayoutStatus;
      readonly arrivalDate: Date;
      readonly createdAt?: Date;
    },
  ): BankPayout {
    this.connectedAccount(accountId);
    const made: BankPayout = {
      amountCents: payout.amountCents,
      currency: payout.currency ?? 'usd',
      status: payout.status ?? 'pending',
      arrivalDate: payout.arrivalDate,
      createdAt: payout.createdAt ?? this.linksExpireAt,
    };
    this.bankPayouts.set(accountId, [...(this.bankPayouts.get(accountId) ?? []), made]);
    return made;
  }

  /** A setup-mode Checkout as the fake has it. */
  checkout(sessionId: string): FakeCheckout {
    const checkout = this.checkouts.get(sessionId);
    if (checkout === undefined) throw new Error(`The fake has no Checkout ${sessionId}.`);
    return checkout;
  }

  /** The payer saves a card on the Checkout's page, which completes it. Returns the card's id. */
  saveCard(sessionId: string): string {
    const checkout = this.checkout(sessionId);
    if (checkout.status !== 'open') throw new Error(`Checkout ${sessionId} is ${checkout.status}.`);
    const card = this.#next('pm');
    this.cards.set(card, { customerId: checkout.customerId });
    this.checkouts.set(sessionId, {
      ...checkout,
      status: 'complete',
      setupIntentId: this.#next('seti'),
      paymentMethodId: card,
    });
    return card;
  }

  /** The Checkout ends without a card. */
  expireCheckout(sessionId: string): void {
    const checkout = this.checkout(sessionId);
    if (checkout.status !== 'open') throw new Error(`Checkout ${sessionId} is ${checkout.status}.`);
    this.checkouts.set(sessionId, { ...checkout, status: 'expired' });
  }

  createCustomer(input: NewCustomer): Promise<{ readonly id: string }> {
    return Promise.resolve().then(() => {
      this.#call('createCustomer');
      const made = this.#objectKeys.get(input.idempotencyKey);
      if (made !== undefined) return { id: made };
      const id = this.#next('cus');
      this.customers.set(id, { id, email: input.email, metadata: { ...input.metadata } });
      this.#objectKeys.set(input.idempotencyKey, id);
      return { id };
    });
  }

  createSetupCheckout(input: NewSetupCheckout): Promise<SetupCheckout> {
    return Promise.resolve().then(() => {
      this.#call(`createSetupCheckout ${input.customerId}`);
      const made = this.#objectKeys.get(input.idempotencyKey);
      if (made === undefined) {
        if (!this.customers.has(input.customerId)) {
          throw new Error(`The fake has no customer ${input.customerId}.`);
        }
        const id = this.#next('cs');
        this.checkouts.set(id, {
          id,
          status: 'open',
          customerId: input.customerId,
          metadata: { ...input.metadata },
          setupIntentId: null,
          paymentMethodId: null,
          url: `https://checkout.stripe.test/c/setup/${id}`,
          currency: input.currency,
          successUrl: input.successUrl,
          cancelUrl: input.cancelUrl,
          expiresAt: input.expiresAt,
        });
        this.#objectKeys.set(input.idempotencyKey, id);
      }
      const checkout = this.checkout(made ?? this.#objectKeys.get(input.idempotencyKey)!);
      return { id: checkout.id, url: checkout.url, expiresAt: checkout.expiresAt };
    });
  }

  retrieveSetupCheckout(sessionId: string): Promise<SetupCheckoutState | null> {
    return Promise.resolve().then(() => {
      this.#call(`retrieveSetupCheckout ${sessionId}`);
      const checkout = this.checkouts.get(sessionId);
      if (checkout === undefined) return null;
      const { id, status, customerId, metadata, setupIntentId, paymentMethodId } = checkout;
      return { id, status, customerId, metadata, setupIntentId, paymentMethodId };
    });
  }

  detachPaymentMethod(paymentMethodId: string): Promise<void> {
    return Promise.resolve().then(() => {
      this.#call(`detachPaymentMethod ${paymentMethodId}`);
      if (this.cards.has(paymentMethodId)) this.cards.set(paymentMethodId, { customerId: null });
    });
  }

  createOffSessionPayment(input: NewOffSessionPayment): Promise<{ readonly id: string }> {
    return Promise.resolve().then(() => {
      this.#call(`createOffSessionPayment ${input.paymentMethodId}`);
      const made = this.#objectKeys.get(input.idempotencyKey);
      if (made !== undefined) return { id: made };
      const id = this.#next('pi');
      this.offSessionPayments.set(id, {
        ...input,
        metadata: { ...input.metadata },
        id,
        status: 'requires_confirmation',
        failureCode: null,
      });
      this.#objectKeys.set(input.idempotencyKey, id);
      return { id };
    });
  }

  confirmOffSessionPayment(
    paymentIntentId: string,
    idempotencyKey: string,
  ): Promise<ChargeOutcome> {
    return Promise.resolve().then(() => {
      this.#call(`confirmOffSessionPayment ${paymentIntentId}`);
      const replayed = this.#confirmed.get(idempotencyKey);
      if (replayed !== undefined) return replayed;
      const payment = this.offSessionPayments.get(paymentIntentId);
      if (payment === undefined) throw new Error(`The fake has no payment ${paymentIntentId}.`);
      if (payment.status !== 'requires_confirmation') return outcomeOf(payment);
      if (this.unconfirmable.has(payment.paymentMethodId)) throw new Error('Stripe is down');
      const card = this.cards.get(payment.paymentMethodId);
      if (card?.customerId !== payment.customerId) {
        throw new Error(
          `Card ${payment.paymentMethodId} is not on customer ${payment.customerId}: it can't be charged.`,
        );
      }
      const outcome = this.cardOutcomes.get(payment.paymentMethodId) ?? { status: 'succeeded' };
      this.#settleOffSession(payment, outcome);
      this.#confirmed.set(idempotencyKey, outcome);
      return outcome;
    });
  }

  cancelPayment(paymentIntentId: string, _idempotencyKey: string): Promise<string | null> {
    return Promise.resolve().then(() => {
      this.#call(`cancelPayment ${paymentIntentId}`);
      const payment = this.offSessionPayments.get(paymentIntentId);
      if (payment === undefined) return null;
      // Like Stripe: a payment that charged, or is charging, doesn't cancel.
      if (payment.status === 'succeeded' || payment.status === 'processing') return payment.status;
      this.offSessionPayments.set(paymentIntentId, { ...payment, status: 'canceled' });
      return 'canceled';
    });
  }

  /** A payment waiting on the bank ends as `outcome` says (#98). */
  finishPayment(paymentIntentId: string, outcome: ChargeOutcome): void {
    const payment = this.offSessionPayments.get(paymentIntentId);
    if (payment?.status !== 'processing') {
      throw new Error(`Payment ${paymentIntentId} is not waiting on the bank.`);
    }
    this.#settleOffSession(payment, outcome);
  }

  #settleOffSession(payment: FakeOffSessionPayment, outcome: ChargeOutcome): void {
    const status =
      outcome.status === 'failed'
        ? 'requires_payment_method'
        : outcome.status === 'processing'
          ? 'processing'
          : 'succeeded';
    this.offSessionPayments.set(payment.id, {
      ...payment,
      status,
      failureCode: outcome.status === 'failed' ? outcome.code : null,
    });
    if (status === 'succeeded') {
      const customer = this.customers.get(payment.customerId);
      this.pay({
        id: payment.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
        metadata: payment.metadata,
        payerEmail: customer?.email ?? null,
      });
    }
  }

  createPaymentCheckout(input: NewPaymentCheckout): Promise<PaymentCheckout> {
    return Promise.resolve().then(() => {
      this.#call(`createPaymentCheckout ${input.customerId ?? 'without a customer'}`);
      const made = this.#objectKeys.get(input.idempotencyKey);
      if (made === undefined) {
        if (input.customerId !== null && !this.customers.has(input.customerId)) {
          throw new Error(`The fake has no customer ${input.customerId}.`);
        }
        if (input.priceId !== undefined) {
          const price = this.prices.get(input.priceId);
          if (price === undefined) throw new Error(`The fake has no price ${input.priceId}.`);
          if (price.amountCents !== input.amountCents || price.currency !== input.currency) {
            throw new Error(`The fake's price ${input.priceId} charges another amount.`);
          }
        } else if (input.quantity !== undefined) {
          throw new Error('Stripe sells a quantity only of a price.');
        }
        const quantity = input.quantity ?? 1;
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
          throw new Error(`Troupe never sells ${String(quantity)} at once.`);
        }
        const id = this.#next('cs');
        this.paymentCheckouts.set(id, {
          id,
          status: 'open',
          paymentStatus: 'unpaid',
          paymentIntentId: null,
          metadata: { ...input.metadata },
          url: `https://checkout.stripe.test/c/pay/${id}`,
          customerId: input.customerId,
          amountCents: input.amountCents * quantity,
          currency: input.currency,
          description: input.description,
          successUrl: input.successUrl,
          cancelUrl: input.cancelUrl,
          expiresAt: input.expiresAt,
          paymentMetadata: { ...input.paymentMetadata },
          transferGroup: input.transferGroup ?? null,
          priceId: input.priceId ?? null,
          quantity,
        });
        this.#objectKeys.set(input.idempotencyKey, id);
      }
      const checkout = this.paymentCheckout(made ?? this.#objectKeys.get(input.idempotencyKey)!);
      return { id: checkout.id, url: checkout.url, expiresAt: checkout.expiresAt };
    });
  }

  saveProduct(product: ProductInput): Promise<void> {
    return Promise.resolve().then(() => {
      this.#call(`saveProduct ${product.id}`);
      // Saving again finds the product by its id, and only renames it.
      const saved = this.products.get(product.id);
      this.products.set(product.id, {
        id: product.id,
        name: product.name,
        metadata: saved?.metadata ?? { ...product.metadata },
      });
      this.#answer('saveProduct');
    });
  }

  createPrice(input: NewPrice): Promise<{ readonly id: string }> {
    return Promise.resolve().then(() => {
      this.#call(`createPrice ${input.productId} ${String(input.amountCents)}`);
      const made = this.#objectKeys.get(input.idempotencyKey);
      if (made !== undefined) {
        const price = this.prices.get(made)!;
        if (
          price.productId !== input.productId ||
          price.currency !== input.currency ||
          price.amountCents !== input.amountCents
        ) {
          throw new Error(`Stripe refuses the key ${input.idempotencyKey} with other parameters.`);
        }
        return { id: made };
      }
      if (!this.products.has(input.productId)) {
        throw new Error(`The fake has no product ${input.productId}.`);
      }
      const id = this.#next('price');
      this.prices.set(id, {
        id,
        productId: input.productId,
        currency: input.currency,
        amountCents: input.amountCents,
        metadata: { ...input.metadata },
      });
      this.#objectKeys.set(input.idempotencyKey, id);
      this.#answer('createPrice');
      return { id };
    });
  }

  paymentCheckout(sessionId: string): FakePaymentCheckout {
    const checkout = this.paymentCheckouts.get(sessionId);
    if (checkout === undefined) throw new Error(`The fake has no payment Checkout ${sessionId}.`);
    return checkout;
  }

  /**
   * The payer pays on a payment-mode Checkout's page, which completes it. Returns the payment, which
   * Stripe settles at once unless `feeCents` is null.
   */
  payCheckout(sessionId: string, options: { readonly feeCents?: number | null } = {}): string {
    const checkout = this.paymentCheckout(sessionId);
    if (checkout.status !== 'open') throw new Error(`Checkout ${sessionId} is ${checkout.status}.`);
    const payment = this.pay({
      amountCents: checkout.amountCents,
      currency: checkout.currency,
      metadata: checkout.paymentMetadata,
      ...(options.feeCents === undefined ? {} : { feeCents: options.feeCents }),
      payerEmail:
        checkout.customerId === null
          ? null
          : (this.customers.get(checkout.customerId)?.email ?? null),
    });
    this.paymentCheckouts.set(sessionId, {
      ...checkout,
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentId: payment.id,
    });
    return payment.id;
  }

  retrievePaymentCheckout(sessionId: string): Promise<PaymentCheckoutState | null> {
    return Promise.resolve().then(() => {
      this.#call(`retrievePaymentCheckout ${sessionId}`);
      const checkout = this.paymentCheckouts.get(sessionId);
      if (checkout === undefined) return null;
      const { id, status, paymentStatus, paymentIntentId, metadata, url, expiresAt } = checkout;
      return {
        id,
        status,
        paymentStatus,
        paymentIntentId,
        metadata,
        url: status === 'open' ? url : null,
        expiresAt,
      };
    });
  }

  expireCheckoutSession(sessionId: string): Promise<string | null> {
    return Promise.resolve().then(() => {
      this.#call(`expireCheckoutSession ${sessionId}`);
      const setup = this.checkouts.get(sessionId);
      if (setup !== undefined) {
        if (setup.status === 'open') this.checkouts.set(sessionId, { ...setup, status: 'expired' });
        return this.checkout(sessionId).status;
      }
      const paying = this.paymentCheckouts.get(sessionId);
      if (paying === undefined) return null;
      if (paying.status === 'open') {
        this.paymentCheckouts.set(sessionId, { ...paying, status: 'expired' });
      }
      return this.paymentCheckout(sessionId).status;
    });
  }

  refundPayment(input: NewRefund): Promise<RefundRecord> {
    return Promise.resolve().then(() => {
      this.#call(`refundPayment ${input.paymentIntentId}`);
      const payment = this.#payments.get(input.paymentIntentId);
      if (payment === undefined)
        throw new Error(`The fake has no payment ${input.paymentIntentId}.`);
      const charge = this.#charge(payment.chargeId);
      const made = this.#objectKeys.get(input.idempotencyKey);
      const refund = made === undefined ? undefined : charge.refunds.find(({ id }) => id === made);
      if (refund !== undefined) {
        return { id: refund.id, amountCents: refund.amountCents, status: 'succeeded' };
      }
      if (input.amountCents <= 0 || input.amountCents > charge.amountCents - refunded(charge)) {
        throw new Error(`Refunding ${input.amountCents} is more than is left of ${charge.id}.`);
      }
      const id = this.refund(charge.id, input.amountCents);
      this.#objectKeys.set(input.idempotencyKey, id);
      return { id, amountCents: input.amountCents, status: 'succeeded' };
    });
  }

  /**
   * Sends money from a charge to a connected account, as Stripe does: never more than is left of
   * the charge, in its currency, and only to an account that can receive transfers.
   */
  createTransfer(input: NewTransfer): Promise<TransferRecord> {
    return Promise.resolve().then(() => {
      this.#call(`createTransfer ${input.sourceChargeId ?? input.group}`);
      const made = this.#objectKeys.get(input.idempotencyKey);
      const existing = made === undefined ? undefined : this.transfers.get(made);
      if (existing !== undefined) return transferRecord(existing);
      const account = this.#accounts.get(input.destination);
      if (account?.transfers !== 'active') {
        throw new Error(`The fake's account ${input.destination} can't receive transfers.`);
      }
      if (input.sourceChargeId === undefined) {
        if (this.balanceShort)
          throw new Error('Stripe failed: invalid_request_error (balance_insufficient).');
        if (input.amountCents <= 0) throw new Error(`Sending ${input.amountCents} is nothing.`);
        const transfer: FakeTransfer = {
          ...input,
          id: this.#next('tr'),
          balanceTransactionId: this.#next('txn'),
          createdAt: this.linksExpireAt,
          reversals: [],
        };
        this.transfers.set(transfer.id, transfer);
        this.#objectKeys.set(input.idempotencyKey, transfer.id);
        return transferRecord(transfer);
      }
      const charge = this.#charge(input.sourceChargeId);
      const sent = [...this.transfers.values()]
        .filter(({ sourceChargeId }) => sourceChargeId === charge.id)
        .reduce((total, { amountCents }) => total + amountCents, 0);
      const currency = charge.balance?.currency ?? charge.currency;
      if (input.currency !== currency) {
        throw new Error(
          `The fake's charge ${charge.id} settled in ${currency}, not ${input.currency}.`,
        );
      }
      if (
        input.amountCents <= 0 ||
        input.amountCents + sent > charge.amountCents - refunded(charge)
      ) {
        throw new Error(`Sending ${input.amountCents} is more than is left of ${charge.id}.`);
      }
      const transfer: FakeTransfer = {
        ...input,
        id: this.#next('tr'),
        balanceTransactionId: this.#next('txn'),
        createdAt: charge.createdAt,
        reversals: [],
      };
      this.transfers.set(transfer.id, transfer);
      this.#objectKeys.set(input.idempotencyKey, transfer.id);
      return transferRecord(transfer);
    });
  }

  listTransfers(group: string): Promise<TransferRecord[]> {
    return Promise.resolve().then(() => {
      this.#call(`listTransfers ${group}`);
      return [...this.transfers.values()]
        .filter((transfer) => transfer.group === group)
        .reverse()
        .map(transferRecord);
    });
  }

  retrieveTransfer(transferId: string): Promise<TransferRecord | null> {
    return Promise.resolve().then(() => {
      this.#call(`retrieveTransfer ${transferId}`);
      const transfer = this.transfers.get(transferId);
      return transfer === undefined ? null : transferRecord(transfer);
    });
  }

  /**
   * Takes money back from a transfer, as Stripe does: never more than is left of it, and nothing
   * from an account that holds too little.
   */
  reverseTransfer(input: NewTransferReversal): Promise<TransferReversalRecord | null> {
    return Promise.resolve().then(() => {
      this.#call(`reverseTransfer ${input.transferId}`);
      const transfer = this.transfers.get(input.transferId);
      if (transfer === undefined) throw new Error(`The fake has no transfer ${input.transferId}.`);
      const made = this.#objectKeys.get(input.idempotencyKey);
      const existing = transfer.reversals.find(({ id }) => id === made);
      if (existing !== undefined) return existing;
      if (this.cantGiveBack.has(transfer.destination)) return null;
      const left = transfer.amountCents - reversedOf(transfer);
      if (input.amountCents <= 0 || input.amountCents > left) {
        throw new Error(`Taking back ${input.amountCents} is more than is left of ${transfer.id}.`);
      }
      return this.#reverse(transfer, input.amountCents, input.metadata, input.idempotencyKey);
    });
  }

  /** Someone takes money back from a transfer at Stripe, as from its dashboard. */
  reverseByHand(transferId: string, amountCents: number): TransferReversalRecord {
    const transfer = this.transfers.get(transferId);
    if (transfer === undefined) throw new Error(`The fake has no transfer ${transferId}.`);
    return this.#reverse(transfer, amountCents, {}, null);
  }

  #reverse(
    transfer: FakeTransfer,
    amountCents: number,
    metadata: Readonly<Record<string, string>>,
    key: string | null,
  ): TransferReversalRecord {
    const reversal: TransferReversalRecord = {
      id: this.#next('trr'),
      amountCents,
      balanceTransactionId: this.#next('txn'),
      metadata: { ...metadata },
      createdAt: this.linksExpireAt,
    };
    transfer.reversals.unshift(reversal);
    if (key !== null) this.#objectKeys.set(key, reversal.id);
    return reversal;
  }

  /**
   * Forgets every idempotency key, as Stripe does a day after a key is used: a request made again
   * then is made anew.
   */
  forgetKeys(): void {
    this.#objectKeys.clear();
  }
}

function reversedOf(transfer: FakeTransfer): number {
  return transfer.reversals.reduce((total, { amountCents }) => total + amountCents, 0);
}

function transferRecord(transfer: FakeTransfer): TransferRecord {
  const { id, amountCents, currency, balanceTransactionId, metadata, createdAt } = transfer;
  return {
    id,
    amountCents,
    currency,
    balanceTransactionId,
    metadata,
    createdAt,
    amountReversedCents: reversedOf(transfer),
    reversals: transfer.reversals.map((reversal) => ({ ...reversal })),
  };
}

function outcomeOf(payment: FakeOffSessionPayment): ChargeOutcome {
  if (payment.status === 'succeeded') return { status: 'succeeded' };
  if (payment.status === 'processing') return { status: 'processing' };
  return { status: 'failed', code: payment.failureCode ?? 'card_error' };
}

/** Stripe's state of a fake account, without what the fake keeps for tests. */
function state(account: FakeConnectedAccount): ConnectedAccountState {
  const { id, country, transfers, payoutsEnabled, detailsSubmitted, requirementsDue } = account;
  return {
    id,
    country,
    transfers,
    payoutsEnabled,
    detailsSubmitted,
    requirementsDue,
    disabledReason: account.disabledReason,
  };
}

/** How much of a charge has gone back to the payer: refunds, less those that failed. */
function refunded(charge: FakeCharge): number {
  return charge.refunds
    .filter((refund) => refund.failureBalance === null)
    .reduce((total, refund) => total + refund.amountCents, 0);
}

/** A test-mode event, for `FakePayments.events` and signed deliveries. */
export function paymentEvent(overrides: Partial<PaymentEvent> = {}): PaymentEvent {
  const id = overrides.id ?? 'evt_test_1';
  const type = overrides.type ?? 'checkout.session.completed';
  const account = overrides.account ?? null;
  const livemode = overrides.livemode ?? false;
  const createdAt = overrides.createdAt ?? new Date('2026-12-09T10:00:00.000Z');
  return {
    id,
    type,
    account,
    livemode,
    createdAt,
    payload: overrides.payload ?? {
      id,
      object: 'event',
      type,
      ...(account === null ? {} : { account }),
      livemode,
      created: Math.floor(createdAt.getTime() / 1000),
      api_version: '2026-11-18.endive',
      data: { object: { id: 'cs_test_1', object: 'checkout.session' } },
    },
  };
}

/**
 * Stripe's event about a Checkout (#97), as its webhook sends it: the session's id and mode, and
 * Troupe's ids on it when given.
 */
export function checkoutEvent(
  type: 'checkout.session.completed' | 'checkout.session.expired',
  sessionId: string,
  options: {
    readonly id?: string;
    readonly mode?: string;
    readonly metadata?: Readonly<Record<string, string>>;
  } = {},
): PaymentEvent {
  const event = paymentEvent({ id: options.id ?? `evt_${type}_${sessionId}`, type });
  return {
    ...event,
    payload: {
      ...event.payload,
      data: {
        object: {
          id: sessionId,
          object: 'checkout.session',
          mode: options.mode ?? 'setup',
          ...(options.metadata === undefined ? {} : { metadata: { ...options.metadata } }),
        },
      },
    },
  };
}
