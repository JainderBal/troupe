import { createHash } from 'node:crypto';
import { Forbidden, InvalidState, NotFound } from '../domain/errors.js';
import { systemActor } from '../domain/events.js';
import {
  BANK_PAYOUTS_SHOWN,
  type ConnectedAccountState,
  parseCountry,
  payeesOf,
  type PayoutAccount,
  payoutAccountChanged,
  payoutAccountFrom,
  type PayoutBalance,
  payoutCountryUnsupported,
  readyToBePaid,
} from '../domain/payout-accounts.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { AccountLink, Payments } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { PayoutAccountRepository } from '../repositories/payout-accounts.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertWebActor } from './authz.js';
import type { EventRecorder } from './events.js';
import type { StripeEventHandler } from './stripe-events.js';

export interface PayoutAccountServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly payoutAccounts: PayoutAccountRepository;
  readonly users: UserRepository;
  readonly projects: ProjectRepository;
  readonly agreements: AgreementRepository;
  /** Null without a Stripe key: then nobody can make or open a payout account. */
  readonly payments: Payments | null;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app, which Stripe's onboarding sends members back to. */
  readonly webUrl: string;
}

/** A payout account, and whether this call made it. */
export interface CreatedPayoutAccount {
  readonly account: PayoutAccount;
  readonly created: boolean;
}

/**
 * The web app's page for a person's payout account: where Stripe's onboarding sends them back,
 * and where reminders send them.
 */
export function payoutSettingsUrl(webUrl: string): string {
  return `${webUrl}/settings/payouts`;
}

function stripeOff(): InvalidState {
  return new InvalidState(
    'stripe_off',
    "Payments are off: STRIPE_SECRET_KEY is not set, so Troupe can't make payout accounts.",
  );
}

function payoutAccountNotFound(): NotFound {
  return new NotFound('payout_account_not_found', "You haven't set up a payout account yet.");
}

/**
 * Stripe's idempotency key for making `userId`'s account in `country`, for `email`. The same
 * request gets the same key, so asking twice at once makes one account. Another request gets
 * another key: Stripe refuses a key again with other parameters, for 30 days.
 */
export function payoutAccountKey(userId: string, country: string, email: string): string {
  const request = createHash('sha256').update(`${country}\n${email}`).digest('hex').slice(0, 16);
  return `payout-account:${userId}:${request}`;
}

/**
 * Members' payout accounts (#37): the Stripe connected accounts Troupe pays them through. Troupe
 * makes the account; the member gives their bank and identity details on Stripe's own pages, and
 * Stripe tells Troupe how the account stands. Only the person whose account it is can make or
 * open it, in the web app: never an agent.
 */
export class PayoutAccountService {
  readonly #deps: PayoutAccountServiceDeps;

  constructor(deps: PayoutAccountServiceDeps) {
    this.#deps = deps;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) throw stripeOff();
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`PayoutAccountService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  async #own(actor: Actor): Promise<PayoutAccount> {
    assertWebActor(actor);
    const account = await this.#deps.payoutAccounts.get(actor.userId);
    if (account === null) throw payoutAccountNotFound();
    return account;
  }

  /**
   * The person's payout account.
   *
   * @throws Forbidden `agent_not_allowed`
   * @throws NotFound `payout_account_not_found`
   */
  get(actor: Actor): Promise<PayoutAccount> {
    return this.#own(actor);
  }

  /**
   * Makes the person's payout account in `country`, where they live. Asked again, it gives back
   * the account they have, whatever the country: Stripe can't move an account to another one.
   *
   * @throws Forbidden `agent_not_allowed`, or `email_unverified` until the person verified their
   *   email: Stripe writes to it about their account
   * @throws Validation `invalid_country`, or `country_unsupported` where Stripe can't pay them
   * @throws InvalidState `stripe_off` without a Stripe key
   * @throws ExternalService `stripe_failed`
   */
  async create(actor: Actor, input: { readonly country: string }): Promise<CreatedPayoutAccount> {
    assertWebActor(actor);
    this.#outsideUnit('create');
    const { unitOfWork, payoutAccounts, users, events, clock, logger } = this.#deps;
    const country = parseCountry(input.country);
    const existing = await payoutAccounts.get(actor.userId);
    if (existing !== null) return { account: existing, created: false };
    const payments = this.#payments();
    const user = await users.get(actor.userId);
    if (user === null) throw new Error(`User ${actor.userId} is signed in but not stored.`);
    if (user.email === null || !user.emailVerified) {
      throw new Forbidden(
        'email_unverified',
        'Verify your email address first: Stripe writes to it about your payout account.',
      );
    }
    const platform = await payments.platformAccount();
    if (!platform.transferCountries.includes(country)) throw payoutCountryUnsupported(country);
    const state = await payments.createConnectedAccount({
      country,
      email: user.email,
      userId: actor.userId,
      idempotencyKey: payoutAccountKey(actor.userId, country, user.email),
    });
    return unitOfWork.run(async () => {
      const account = payoutAccountFrom(actor.userId, state, clock.now());
      if (!(await payoutAccounts.insert(account))) {
        // Another request made it first: with the same key, the same account. One asked
        // differently at the same moment made another, which stays unused.
        const kept = await payoutAccounts.get(actor.userId);
        if (kept === null) throw new Error(`The payout account of ${actor.userId} went missing.`);
        return { account: kept, created: false };
      }
      await events.record({
        type: 'payout_account.created',
        projectId: null,
        actor,
        audience: { kind: 'users', userIds: [actor.userId] },
        payload: { country: account.country, status: account.status },
      });
      logger.info({ userId: actor.userId, country }, 'payout account created');
      return { account, created: true };
    });
  }

  /**
   * A link to Stripe's onboarding for the person's account, made fresh each time: Stripe's links
   * work once, and expire within minutes. It is never logged or kept.
   *
   * @throws Forbidden `agent_not_allowed`
   * @throws NotFound `payout_account_not_found`
   * @throws InvalidState `payout_account_disabled`, or `stripe_off` without a Stripe key
   * @throws ExternalService `stripe_failed`
   */
  async onboardingLink(actor: Actor): Promise<AccountLink> {
    this.#outsideUnit('onboardingLink');
    const account = await this.#own(actor);
    if (account.status === 'disabled') {
      throw new InvalidState(
        'payout_account_disabled',
        'Stripe disabled this payout account, so there is nothing more to set up.',
      );
    }
    const settings = payoutSettingsUrl(this.#deps.webUrl);
    return this.#payments().createOnboardingLink(account.stripeAccountId, {
      returnUrl: settings,
      refreshUrl: `${settings}?link=expired`,
    });
  }

  /**
   * A link that signs the person in to their account's Express dashboard on Stripe, once it is
   * enabled. It is never logged or kept.
   *
   * @throws Forbidden `agent_not_allowed`
   * @throws NotFound `payout_account_not_found`
   * @throws InvalidState `payout_account_not_enabled`, or `stripe_off` without a Stripe key
   * @throws ExternalService `stripe_failed`
   */
  async dashboardLink(actor: Actor): Promise<AccountLink> {
    this.#outsideUnit('dashboardLink');
    const account = await this.#own(actor);
    if (account.status !== 'enabled') {
      throw new InvalidState(
        'payout_account_not_enabled',
        "Your payout account's dashboard opens once Stripe has enabled it.",
      );
    }
    const settings = payoutSettingsUrl(this.#deps.webUrl);
    return this.#payments().createDashboardLink(
      account.stripeAccountId,
      `${settings}?link=expired`,
    );
  }

  /**
   * What the person's payout account holds (#149), by currency, available to pay out to their
   * bank and pending, and its latest payouts to their bank, newest first. Read from Stripe each
   * time, and never logged or kept. An account still onboarding, or disabled, reads too: Stripe
   * pays out what is available on its own schedule, once it can.
   *
   * @throws Forbidden `agent_not_allowed`
   * @throws NotFound `payout_account_not_found`
   * @throws InvalidState `stripe_off` without a Stripe key
   * @throws ExternalService `stripe_failed`
   */
  async balance(actor: Actor): Promise<PayoutBalance> {
    this.#outsideUnit('balance');
    const account = await this.#own(actor);
    const payments = this.#payments();
    const [held, bankPayouts] = await Promise.all([
      payments.retrieveConnectedBalance(account.stripeAccountId),
      payments.listBankPayouts(account.stripeAccountId, BANK_PAYOUTS_SHOWN),
    ]);
    return { ...held, bankPayouts };
  }

  /**
   * Reads the person's account from Stripe again, for when its webhook is late.
   *
   * @throws Forbidden `agent_not_allowed`
   * @throws NotFound `payout_account_not_found`
   * @throws InvalidState `stripe_off` without a Stripe key
   * @throws ExternalService `stripe_failed`
   */
  async refresh(actor: Actor): Promise<PayoutAccount> {
    this.#outsideUnit('refresh');
    const account = await this.#own(actor);
    const state = await this.#payments().retrieveConnectedAccount(account.stripeAccountId);
    if (state === null) {
      throw new Error(`Stripe has no account ${account.stripeAccountId}, which Troupe keeps.`);
    }
    return (await this.#save(state)) ?? account;
  }

  /**
   * Brings a payout account up to date with Stripe, for its `account.updated` event: Stripe is
   * read afresh, so events that come twice or out of order change nothing. An account Troupe
   * doesn't keep is passed over.
   *
   * @throws InvalidState `stripe_off` without a Stripe key
   * @throws ExternalService `stripe_failed`
   */
  async sync(stripeAccountId: string): Promise<PayoutAccount | null> {
    this.#outsideUnit('sync');
    const state = await this.#payments().retrieveConnectedAccount(stripeAccountId);
    if (state === null) {
      this.#deps.logger.warn(
        { stripeAccountId },
        'payout account sync: Stripe has no such account',
      );
      return null;
    }
    const saved = await this.#save(state);
    if (saved === null) {
      this.#deps.logger.info({ stripeAccountId }, "payout account sync: not one of Troupe's");
    }
    return saved;
  }

  /** Saves what Stripe says of an account Troupe keeps, telling its person when it changed. */
  #save(state: ConnectedAccountState): Promise<PayoutAccount | null> {
    const { unitOfWork, payoutAccounts, events, clock, logger } = this.#deps;
    return unitOfWork.run(async () => {
      const current = await payoutAccounts.byStripeAccount(state.id, { forUpdate: true });
      if (current === null) return null;
      const next = payoutAccountFrom(current.userId, state, clock.now(), current);
      if (!payoutAccountChanged(current, next)) return current;
      await payoutAccounts.update(next);
      await events.record({
        type: 'payout_account.updated',
        projectId: null,
        actor: systemActor(current.userId),
        audience: { kind: 'users', userIds: [current.userId] },
        payload: {
          from: current.status,
          status: next.status,
          transfersActive: next.transfersActive,
          payoutsEnabled: next.payoutsEnabled,
        },
      });
      logger.info(
        { userId: current.userId, from: current.status, status: next.status },
        'payout account updated',
      );
      return next;
    });
  }

  /**
   * Reminds the members an agreement pays whose payout account isn't ready, once it takes effect.
   * Runs in the unit of the consumer that took `terms.accepted`; an agreement made since then
   * reminds its own. Returns who was reminded.
   */
  async remindPayees(projectId: string, proposalId: string): Promise<string[]> {
    const { agreements, payoutAccounts, projects, events } = this.#deps;
    const agreement = await agreements.current(projectId);
    if (agreement?.proposalId !== proposalId) return [];
    const payees = payeesOf(agreement.split);
    const accounts = await payoutAccounts.many(payees);
    const ready = new Set(accounts.filter(readyToBePaid).map((account) => account.userId));
    const unready = payees.filter((userId) => !ready.has(userId));
    if (unready.length === 0) return [];
    const project = await projects.get(projectId);
    if (project === null) return [];
    await events.record({
      type: 'payout_account.needed',
      projectId,
      actor: systemActor(project.createdBy),
      audience: { kind: 'users', userIds: unready },
      payload: { userIds: unready, agreementVersion: agreement.version },
    });
    return unready;
  }
}

/**
 * What payout accounts do with Stripe's events (#37): a connected account that changed is read
 * again. Only for events on connected accounts.
 */
export function payoutAccountEventHandlers(service: PayoutAccountService): StripeEventHandler[] {
  return [
    {
      name: 'payout-accounts',
      types: ['account.updated'],
      handle: async (event) => {
        if (event.endpoint !== 'connect' || event.account === null) return;
        await service.sync(event.account);
      },
    },
  ];
}
