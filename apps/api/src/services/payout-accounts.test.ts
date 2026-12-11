import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Forbidden, InvalidState, NotFound, Validation } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { SplitLine } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { AccountLink, OnboardingUrls } from '../ports/payments.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments, NEW_ACCOUNT_REQUIREMENTS } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import {
  payoutAccountEventHandlers,
  payoutAccountKey,
  payoutSettingsUrl,
} from './payout-accounts.js';

/** Stripe as the fake has it, keeping where each onboarding link sends the member. */
class RecordingPayments extends FakePayments {
  readonly onboardingUrls: OnboardingUrls[] = [];

  override createOnboardingLink(accountId: string, urls: OnboardingUrls): Promise<AccountLink> {
    this.onboardingUrls.push(urls);
    return super.createOnboardingLink(accountId, urls);
  }
}

describe('PayoutAccountService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: RecordingPayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  let project: Project;
  const settings = `${TEST_WEB_ORIGIN}/settings/payouts`;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    logger = new MemoryLogger();
    ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new RecordingPayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    // What setting up the project told anyone is not what these tests are about.
    await memory.relayEvents();
    await memory.mail.email.clearMailbox();
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ audience, payload }) => ({ audience, payload }));
  }

  function agent(actor: Actor): Actor {
    return { userId: actor.userId, via: 'claude_code', projectId: project.id };
  }

  /** What Stripe says of `actor`'s account once they finish onboarding, read again by Troupe. */
  async function enable(actor: Actor): Promise<void> {
    const { account } = await memory.payoutAccounts.create(actor, { country: 'CA' });
    stripe.completeOnboarding(account.stripeAccountId);
    await memory.payoutAccounts.refresh(actor);
  }

  describe('create', () => {
    it('makes the account in the country the member lives in, with Stripe collecting the rest', async () => {
      const { account, created } = await memory.payoutAccounts.create(ada, { country: ' ca ' });

      expect(created).toBe(true);
      expect(account).toEqual({
        userId: ada.userId,
        stripeAccountId: 'acct_test1',
        country: 'CA',
        status: 'onboarding',
        transfersActive: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        requirementsDue: [...NEW_ACCOUNT_REQUIREMENTS].sort(),
        disabledReason: 'requirements.past_due',
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      const email = (await identity.users.get(ada.userId))?.email ?? '';
      expect(stripe.connectedAccount('acct_test1')).toMatchObject({
        userId: ada.userId,
        email,
        idempotencyKey: payoutAccountKey(ada.userId, 'CA', email),
      });
      expect(await memory.payoutAccounts.get(ada)).toEqual(account);
      expect(events('payout_account.created')).toEqual([
        {
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: { country: 'CA', status: 'onboarding' },
        },
      ]);
    });

    it('gives back the account the member has, wherever they now say they live', async () => {
      const first = await memory.payoutAccounts.create(ada, { country: 'CA' });
      clock.advance({ minutes: 5 });

      expect(await memory.payoutAccounts.create(ada, { country: 'US' })).toEqual({
        account: first.account,
        created: false,
      });
      expect(stripe.calls.filter((call) => call.startsWith('createConnectedAccount'))).toEqual([
        'createConnectedAccount CA',
      ]);
      expect(events('payout_account.created')).toHaveLength(1);
    });

    it('makes one account when the member asks twice at once', async () => {
      const both = await Promise.all([
        memory.payoutAccounts.create(ada, { country: 'CA' }),
        memory.payoutAccounts.create(ada, { country: 'CA' }),
      ]);

      expect(both.map(({ created }) => created).sort()).toEqual([false, true]);
      expect(both[0].account).toEqual(both[1].account);
      expect(events('payout_account.created')).toHaveLength(1);
    });

    it('needs an address the member proved is theirs, which Stripe writes to', async () => {
      const userId = randomUUID();
      await identity.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: 'linus@example.com',
        emailVerified: false,
        displayName: 'Linus',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: clock.now(),
      });

      const failure = await memory.payoutAccounts
        .create({ userId, via: 'web' }, { country: 'US' })
        .catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(Forbidden);
      expect(failure).toMatchObject({ code: 'email_unverified' });
      expect(stripe.calls).toEqual([]);
    });

    it("refuses a country Troupe's account can't pay, or one that isn't a country", async () => {
      const unsupported = await memory.payoutAccounts
        .create(ada, { country: 'JP' })
        .catch((e: unknown) => e);
      const invalid = await memory.payoutAccounts
        .create(ada, { country: 'Canada' })
        .catch((e: unknown) => e);

      expect(unsupported).toBeInstanceOf(Validation);
      expect(unsupported).toMatchObject({
        code: 'country_unsupported',
        fieldErrors: [expect.objectContaining({ path: 'country' })],
      });
      expect(invalid).toMatchObject({ code: 'invalid_country' });
      expect(stripe.calls.some((call) => call.startsWith('createConnectedAccount'))).toBe(false);
      await expect(memory.payoutAccounts.get(ada)).rejects.toBeInstanceOf(NotFound);
    });

    it("refuses a country Stripe won't make the account in, and makes it in another", async () => {
      stripe.refusedCountries.add('GB');

      const refused = await memory.payoutAccounts
        .create(ada, { country: 'GB' })
        .catch((e: unknown) => e);
      const { created } = await memory.payoutAccounts.create(ada, { country: 'CA' });

      expect(refused).toBeInstanceOf(Validation);
      expect(refused).toMatchObject({
        code: 'country_unsupported',
        fieldErrors: [expect.objectContaining({ path: 'country' })],
      });
      expect(created).toBe(true);
      expect(stripe.calls.filter((call) => call.startsWith('createConnectedAccount'))).toEqual([
        'createConnectedAccount GB',
        'createConnectedAccount CA',
      ]);
    });

    it('keys each request to Stripe by what it asks, so a changed one is a new request', () => {
      const key = payoutAccountKey(ada.userId, 'CA', 'ada@example.com');

      expect(key).toMatch(new RegExp(`^payout-account:${ada.userId}:[0-9a-f]{16}$`));
      expect(payoutAccountKey(ada.userId, 'CA', 'ada@example.com')).toBe(key);
      expect(payoutAccountKey(ada.userId, 'US', 'ada@example.com')).not.toBe(key);
      expect(payoutAccountKey(ada.userId, 'CA', 'ada@example.org')).not.toBe(key);
      expect(payoutAccountKey(grace.userId, 'CA', 'ada@example.com')).not.toBe(key);
    });

    it('needs payments on', async () => {
      const offIdentity = createMemoryIdentity({ clock, ids, logger });
      const off = createMemoryProjects(offIdentity, { clock, ids, logger }, { payments: null });
      const result = await offIdentity.identity.authenticate(new Headers(signedInAs('ada')));
      if (!result.ok) throw new Error('could not sign ada in');

      const failure = await off.payoutAccounts
        .create(result.actor, { country: 'CA' })
        .catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(InvalidState);
      expect(failure).toMatchObject({ code: 'stripe_off' });
    });
  });

  it('lets only the person, in the web app, make or open their account: never an agent', async () => {
    await memory.payoutAccounts.create(ada, { country: 'CA' });
    const calls = stripe.calls.length;

    for (const attempt of [
      () => memory.payoutAccounts.create(agent(grace), { country: 'CA' }),
      () => memory.payoutAccounts.get(agent(ada)),
      () => memory.payoutAccounts.onboardingLink(agent(ada)),
      () => memory.payoutAccounts.dashboardLink(agent(ada)),
      () => memory.payoutAccounts.refresh(agent(ada)),
      () => memory.payoutAccounts.balance(agent(ada)),
    ]) {
      const failure = await attempt().catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(Forbidden);
      expect(failure).toMatchObject({ code: 'agent_not_allowed' });
    }
    expect(stripe.calls).toHaveLength(calls);
  });

  describe('onboardingLink', () => {
    it('makes a fresh link each time, back to the settings, and never logs or keeps it', async () => {
      const { account } = await memory.payoutAccounts.create(ada, { country: 'CA' });

      const first = await memory.payoutAccounts.onboardingLink(ada);
      const second = await memory.payoutAccounts.onboardingLink(ada);

      expect(first).toEqual({
        url: `https://connect.stripe.test/setup/${account.stripeAccountId}?back=${encodeURIComponent(settings)}`,
        expiresAt: stripe.linksExpireAt,
      });
      expect(second).toEqual(first);
      expect(stripe.onboardingUrls).toEqual([
        { returnUrl: settings, refreshUrl: `${settings}?link=expired` },
        { returnUrl: settings, refreshUrl: `${settings}?link=expired` },
      ]);
      expect(JSON.stringify(logger.entries)).not.toContain('connect.stripe.test');
      expect(JSON.stringify([...identity.store.table('outbox_events').values()])).not.toContain(
        'connect.stripe.test',
      );
    });

    it('refuses without an account, and once Stripe disabled it', async () => {
      expect(
        await memory.payoutAccounts.onboardingLink(ada).catch((e: unknown) => e),
      ).toMatchObject({ code: 'payout_account_not_found' });
      const { account } = await memory.payoutAccounts.create(ada, { country: 'CA' });
      stripe.updateAccount(account.stripeAccountId, { disabledReason: 'rejected.fraud' });
      await memory.payoutAccounts.sync(account.stripeAccountId);

      const failure = await memory.payoutAccounts.onboardingLink(ada).catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(InvalidState);
      expect(failure).toMatchObject({ code: 'payout_account_disabled' });
    });
  });

  describe('dashboardLink', () => {
    it('opens the Express dashboard once Stripe enabled the account', async () => {
      const { account } = await memory.payoutAccounts.create(ada, { country: 'CA' });

      const early = await memory.payoutAccounts.dashboardLink(ada).catch((e: unknown) => e);
      expect(early).toBeInstanceOf(InvalidState);
      expect(early).toMatchObject({ code: 'payout_account_not_enabled' });
      expect(stripe.calls.some((call) => call.startsWith('createDashboardLink'))).toBe(false);

      stripe.completeOnboarding(account.stripeAccountId);
      await memory.payoutAccounts.refresh(ada);

      expect(await memory.payoutAccounts.dashboardLink(ada)).toEqual({
        // Once it expired, Stripe sends them back to the settings for a new one.
        url:
          `https://connect.stripe.test/express/${account.stripeAccountId}` +
          `?refresh=${encodeURIComponent(`${settings}?link=expired`)}`,
        expiresAt: stripe.linksExpireAt,
      });
      expect(JSON.stringify(logger.entries)).not.toContain('connect.stripe.test');
    });
  });

  describe('balance (#149)', () => {
    const day = 86_400_000;
    const at = (days: number) => new Date(clock.now().getTime() + days * day);

    /** Troupe sends `amountCents` to `actor`'s account, as a payout's transfer does. */
    async function sendTo(actor: Actor, amountCents: number): Promise<string> {
      const account = (await memory.payoutAccounts.get(actor)).stripeAccountId;
      await stripe.createTransfer({
        destination: account,
        amountCents,
        currency: 'cad',
        group: `payout_${randomUUID()}`,
        metadata: {},
        idempotencyKey: randomUUID(),
      });
      return account;
    }

    it('reads what the account holds, and its latest payouts to the bank, newest first', async () => {
      await enable(ada);
      const account = await sendTo(ada, 64_000);
      stripe.pendingBalances.set(account, [{ currency: 'cad', amountCents: 1_250 }]);
      stripe.payOutToBank(account, {
        amountCents: 9_500,
        currency: 'cad',
        status: 'paid',
        arrivalDate: at(-1),
        createdAt: at(-3),
      });
      stripe.payOutToBank(account, {
        amountCents: 20_000,
        currency: 'cad',
        status: 'in_transit',
        arrivalDate: at(2),
        createdAt: at(0),
      });
      // A payout the bank sent back leaves the money in the account.
      stripe.payOutToBank(account, {
        amountCents: 5_000,
        currency: 'cad',
        status: 'failed',
        arrivalDate: at(-5),
        createdAt: at(-6),
      });

      expect(await memory.payoutAccounts.balance(ada)).toEqual({
        available: [{ currency: 'cad', amountCents: 34_500 }],
        pending: [{ currency: 'cad', amountCents: 1_250 }],
        bankPayouts: [
          {
            amountCents: 20_000,
            currency: 'cad',
            status: 'in_transit',
            arrivalDate: at(2),
            createdAt: at(0),
          },
          {
            amountCents: 9_500,
            currency: 'cad',
            status: 'paid',
            arrivalDate: at(-1),
            createdAt: at(-3),
          },
          {
            amountCents: 5_000,
            currency: 'cad',
            status: 'failed',
            arrivalDate: at(-5),
            createdAt: at(-6),
          },
        ],
      });
      expect(stripe.calls.slice(-2)).toEqual([
        `retrieveConnectedBalance ${account}`,
        `listBankPayouts ${account}`,
      ]);
      // Someone's money is never logged.
      expect(JSON.stringify(logger.entries)).not.toContain('34500');
    });

    it('shows only the latest ten payouts to the bank', async () => {
      await enable(ada);
      const account = await sendTo(ada, 12_000);
      for (let n = 1; n <= 12; n += 1) {
        stripe.payOutToBank(account, {
          amountCents: n * 100,
          currency: 'cad',
          status: 'paid',
          arrivalDate: at(n - 10),
          createdAt: at(n - 12),
        });
      }

      const { available, bankPayouts } = await memory.payoutAccounts.balance(ada);

      expect(available).toEqual([{ currency: 'cad', amountCents: 12_000 - 7_800 }]);
      expect(bankPayouts.map(({ amountCents }) => amountCents)).toEqual([
        1_200, 1_100, 1_000, 900, 800, 700, 600, 500, 400, 300,
      ]);
    });

    it('reads an account still onboarding, which holds nothing yet', async () => {
      await memory.payoutAccounts.create(grace, { country: 'CA' });

      expect(await memory.payoutAccounts.balance(grace)).toEqual({
        available: [],
        pending: [],
        bankPayouts: [],
      });
    });

    it("is nobody's before they set up an account, and needs payments on", async () => {
      const missing = await memory.payoutAccounts.balance(grace).catch((e: unknown) => e);
      expect(missing).toBeInstanceOf(NotFound);
      expect(missing).toMatchObject({ code: 'payout_account_not_found' });
      expect(stripe.calls.some((call) => call.startsWith('retrieveConnectedBalance'))).toBe(false);

      const offIdentity = createMemoryIdentity({ clock, ids, logger });
      const off = createMemoryProjects(offIdentity, { clock, ids, logger }, { payments: null });
      const result = await offIdentity.identity.authenticate(new Headers(signedInAs('ada')));
      if (!result.ok) throw new Error('could not sign ada in');
      await off.unitOfWork.run(() =>
        off.payoutAccountRepository.insert({
          userId: result.actor.userId,
          stripeAccountId: 'acct_test9',
          country: 'CA',
          status: 'enabled',
          transfersActive: true,
          payoutsEnabled: true,
          detailsSubmitted: true,
          requirementsDue: [],
          disabledReason: null,
          createdAt: clock.now(),
          updatedAt: clock.now(),
        }),
      );
      const failure = await off.payoutAccounts.balance(result.actor).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(InvalidState);
      expect(failure).toMatchObject({ code: 'stripe_off' });
    });
  });

  describe('sync', () => {
    it('saves what Stripe now says, telling the member each time it changes', async () => {
      const { account } = await memory.payoutAccounts.create(ada, { country: 'CA' });
      const id = account.stripeAccountId;
      const created = clock.now();
      stripe.updateAccount(id, {
        detailsSubmitted: true,
        transfers: 'pending',
        requirementsDue: [],
        disabledReason: 'requirements.pending_verification',
      });
      const checking = clock.advance({ minutes: 5 });

      expect(await memory.payoutAccounts.sync(id)).toMatchObject({
        status: 'restricted',
        detailsSubmitted: true,
        createdAt: created,
        updatedAt: checking,
      });
      // The same again, as Stripe sends events twice: nothing changes, nobody is told.
      clock.advance({ minutes: 1 });
      expect(await memory.payoutAccounts.sync(id)).toMatchObject({ updatedAt: checking });
      stripe.completeOnboarding(id);
      clock.advance({ minutes: 1 });
      expect(await memory.payoutAccounts.sync(id)).toMatchObject({ status: 'enabled' });

      expect(events('payout_account.updated')).toEqual([
        {
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: {
            from: 'onboarding',
            status: 'restricted',
            transfersActive: false,
            payoutsEnabled: false,
          },
        },
        {
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: {
            from: 'restricted',
            status: 'enabled',
            transfersActive: true,
            payoutsEnabled: true,
          },
        },
      ]);
    });

    it("passes over an account that isn't Troupe's, or that Stripe doesn't have", async () => {
      const other = await stripe.createConnectedAccount({
        country: 'US',
        email: 'someone@example.com',
        userId: randomUUID(),
        idempotencyKey: 'elsewhere',
      });

      expect(await memory.payoutAccounts.sync(other.id)).toBeNull();
      expect(await memory.payoutAccounts.sync('acct_testGone')).toBeNull();
      expect(events('payout_account.updated')).toEqual([]);
    });

    it('reads the account again when the member asks, as a late webhook would', async () => {
      await expect(memory.payoutAccounts.refresh(ada)).rejects.toBeInstanceOf(NotFound);
      await enable(ada);

      expect(await memory.payoutAccounts.get(ada)).toMatchObject({
        status: 'enabled',
        transfersActive: true,
        payoutsEnabled: true,
        requirementsDue: [],
      });
    });

    it("is run for account.updated on a member's account, at the Connect endpoint only", async () => {
      const { account } = await memory.payoutAccounts.create(ada, { country: 'CA' });
      stripe.completeOnboarding(account.stripeAccountId);
      const [handler] = payoutAccountEventHandlers(memory.payoutAccounts);
      const event = (changes: Partial<StoredStripeEvent>): StoredStripeEvent => ({
        id: 'evt_test_1',
        endpoint: 'connect',
        type: 'account.updated',
        account: account.stripeAccountId,
        payload: {},
        createdAt: clock.now(),
        receivedAt: clock.now(),
        status: 'pending',
        attempts: 0,
        lastError: null,
        processedAt: null,
        ...changes,
      });

      expect(handler).toMatchObject({ name: 'payout-accounts', types: ['account.updated'] });
      await handler?.handle(event({ endpoint: 'platform', account: null }));
      expect(await memory.payoutAccounts.get(ada)).toMatchObject({ status: 'onboarding' });
      await handler?.handle(event({}));
      expect(await memory.payoutAccounts.get(ada)).toMatchObject({ status: 'enabled' });
    });
  });

  describe('remindPayees', () => {
    /** In the project, credited only. */
    let alan: Actor;

    beforeEach(async () => {
      alan = await signIn('alan');
      await addMember(memory, project.id, alan.userId);
      await memory.relayEvents();
    });

    const split = (): SplitLine[] => [
      { userId: ada.userId, kind: 'share', bps: 10_000 },
      { userId: grace.userId, kind: 'fixed', cents: 20_000 },
      { userId: alan.userId, kind: 'credit' },
    ];

    /** Ada proposes the split and the others accept it: the id of the proposal now in force. */
    async function agree(basedOnVersion?: number): Promise<string> {
      const proposal = await memory.terms.propose(ada, project.id, {
        ...(basedOnVersion === undefined ? {} : { basedOnVersion }),
        notes: 'The launch.',
        deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
        split: split(),
      });
      await memory.terms.accept(grace, project.id, proposal.version);
      await memory.terms.accept(alan, project.id, proposal.version);
      const agreement = await memory.agreementRepository.current(project.id);
      if (agreement === null) throw new Error('the terms are not in force');
      return agreement.proposalId;
    }

    function remind(proposalId: string): Promise<string[]> {
      return identity.unitOfWork.run(() =>
        memory.payoutAccounts.remindPayees(project.id, proposalId),
      );
    }

    async function inbox(actor: Actor) {
      const page = await memory.notifications.list(actor, { limit: 100 });
      return page.items
        .map(({ notification: { type, data } }) => ({ type, data }))
        .filter(({ type }) => type === 'payout_account_needed');
    }

    it('reminds the members the terms pay whose account is not ready, in the app and by email', async () => {
      await enable(grace);
      await memory.payoutAccounts.create(ada, { country: 'CA' });
      const proposalId = await agree();
      await memory.relayEvents();
      await memory.mail.email.clearMailbox();

      expect(await remind(proposalId)).toEqual([ada.userId]);

      expect(events('payout_account.needed')).toEqual([
        {
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: { userIds: [ada.userId], agreementVersion: 1 },
        },
      ]);
      await memory.relayEvents();
      expect(await inbox(ada)).toEqual([
        { type: 'payout_account_needed', data: { agreementVersion: 1 } },
      ]);
      expect(await inbox(grace)).toEqual([]);
      expect(await inbox(alan)).toEqual([]);
      const emails = await memory.mail.email.mailbox();
      expect(emails.map(({ to, template, subject }) => ({ to, template, subject }))).toEqual([
        {
          to: (await identity.users.get(ada.userId))?.email,
          template: 'payout-account-needed',
          subject: 'Set up your payout account to be paid for Spring launch',
        },
      ]);
      expect(emails[0]?.text).toContain(settings);
      // The feed is for the project's work: the reminder is Ada's alone.
      expect(
        (await memory.activity.list(ada, project.id, { limit: 100 })).items.map(
          ({ activity }) => activity.type,
        ),
      ).not.toContain('payout_account.needed');
    });

    it('reminds nobody when everyone paid can be, or for terms no longer in force', async () => {
      await enable(ada);
      await enable(grace);
      const first = await agree();
      expect(await remind(first)).toEqual([]);

      const amended = await agree(1);
      // Then Stripe disables Ada's account.
      const { stripeAccountId } = await memory.payoutAccounts.get(ada);
      stripe.updateAccount(stripeAccountId, { disabledReason: 'rejected.other' });
      await memory.payoutAccounts.sync(stripeAccountId);

      expect(amended).not.toBe(first);
      expect(await remind(first)).toEqual([]);
      expect(await remind(amended)).toEqual([ada.userId]);
      expect(events('payout_account.needed')).toHaveLength(1);
    });
  });

  describe('member lists', () => {
    it('say whether a payout can pay each member the terms pay, and nothing of their account', async () => {
      const alan = await signIn('alan');
      await addMember(memory, project.id, alan.userId);
      const readiness = async () =>
        Object.fromEntries(
          (await memory.members.list(grace, project.id)).map(({ user, payoutReady }) => [
            user.id,
            payoutReady,
          ]),
        );

      expect(await readiness()).toEqual({
        [ada.userId]: null,
        [grace.userId]: null,
        [alan.userId]: null,
      });

      await enable(grace);
      const proposal = await memory.terms.propose(ada, project.id, {
        notes: 'The launch.',
        deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
        split: [
          { userId: ada.userId, kind: 'share', bps: 10_000 },
          { userId: grace.userId, kind: 'fixed', cents: 20_000 },
          { userId: alan.userId, kind: 'credit' },
        ],
      });
      await memory.terms.accept(grace, project.id, proposal.version);
      await memory.terms.accept(alan, project.id, proposal.version);

      expect(await readiness()).toEqual({
        [ada.userId]: false,
        [grace.userId]: true,
        [alan.userId]: null,
      });
      expect(await memory.members.me(alan, project.id)).toMatchObject({ payoutReady: null });
      expect(await memory.members.me(ada, project.id)).toMatchObject({ payoutReady: false });
    });
  });

  it('sends members to the payout settings of the web app', () => {
    expect(payoutSettingsUrl('https://app.example.com')).toBe(
      'https://app.example.com/settings/payouts',
    );
  });
});
