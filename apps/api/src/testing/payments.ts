import type { BalanceMove } from '../domain/ledger.js';
import type { ConnectedAccountState } from '../domain/payout-accounts.js';
import type {
  AccountLink,
  ChargeRecord,
  NewConnectedAccount,
  NewCustomer,
  NewSetupCheckout,
  OnboardingUrls,
  PaymentEvent,
  PaymentList,
  PaymentRecord,
  Payments,
  PlatformAccount,
  SetupCheckout,
  SetupCheckoutState,
} from '../ports/payments.js';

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

/** A connected account as the fake keeps it: Stripe's state, and what it was made with. */
export interface FakeConnectedAccount extends ConnectedAccountState {
  readonly userId: string;
  readonly email: string | null;
  readonly crossBorder: boolean;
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
      return this.#record(paymentIntentId);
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
        crossBorder: input.crossBorder,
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

  createDashboardLink(accountId: string): Promise<AccountLink> {
    return Promise.resolve().then(() => {
      this.#call(`createDashboardLink ${accountId}`);
      // Stripe refuses a dashboard to an account that hasn't finished onboarding.
      if (!this.connectedAccount(accountId).detailsSubmitted) {
        throw new Error(`Account ${accountId} hasn't finished onboarding.`);
      }
      return { url: `https://connect.stripe.test/express/${accountId}`, expiresAt: null };
    });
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

/** Stripe's event about a Checkout (#97), as its webhook sends it: the session's id and mode. */
export function checkoutEvent(
  type: 'checkout.session.completed' | 'checkout.session.expired',
  sessionId: string,
  options: { readonly id?: string; readonly mode?: string } = {},
): PaymentEvent {
  const event = paymentEvent({ id: options.id ?? `evt_${type}_${sessionId}`, type });
  return {
    ...event,
    payload: {
      ...event.payload,
      data: {
        object: { id: sessionId, object: 'checkout.session', mode: options.mode ?? 'setup' },
      },
    },
  };
}
