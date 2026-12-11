import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Pledge, PledgeStatus } from '../domain/campaigns.js';
import { Forbidden, NotFound } from '../domain/errors.js';
import { type IncomeKind, paymentMetadata } from '../domain/ledger.js';
import { type Flow, NO_FLOW } from '../domain/money-summary.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
} from '../jobs/contributions.js';
import { refundContributionJob, releaseCostJob } from '../jobs/costs.js';
import { registerJobs } from '../jobs/definition.js';
import { payoutsConsumer, reverseTransferJob, sendPayoutJob } from '../jobs/payouts.js';
import { buildDataExportJob } from '../jobs/privacy.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { checkoutIdOf } from '../testing/campaigns.js';
import { checkoutEvent, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { contributionEventHandlers } from './contributions.js';
import type { MoneyPage } from './money.js';

const START = '2027-03-01T10:00:00.000Z';

const flow = (overrides: Partial<Flow>): Flow => ({ ...NO_FLOW, ...overrides });

/** Each person's earnings add up to what payouts paid out, and their money to what moved. */
function expectBalanced(page: MoneyPage): void {
  for (const money of page.currencies) {
    const earned = money.members.reduce((cents, member) => cents + member.earnedCents, 0);
    expect(earned).toBe(money.paidOutCents);
    for (const member of money.members) {
      expect(member.earnedCents + member.costsRepaidCents, member.userId).toBe(
        member.sentCents - member.reversedCents + member.waitingCents - member.owedCents,
      );
    }
  }
}

describe('MoneyService (#41)', () => {
  let clock: FixedClock;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project: half of everything. */
  let ada: Actor;
  /** A member: 30%, who books the studio and receives the AdSense. */
  let grace: Actor;
  /** A member: 20%. */
  let linus: Actor;
  let project: Project;
  /** The terms' sources' keys. */
  let backing: string;
  let sales: string;
  let adsense: string;
  let graceAccount: string;
  /** The events the payouts consumer has heard, by id. */
  let heardIds: Set<string>;

  beforeEach(async () => {
    clock = new FixedClock(START);
    const logger = new MemoryLogger();
    ids = new SequentialIds();
    stripe = new FakePayments();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    heardIds = new Set();
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across three channels.',
    }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, linus.userId);
    const proposal = await memory.terms.propose(ada, project.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 3_000 },
        { userId: linus.userId, bps: 2_000 },
      ],
      sources: [
        { label: 'Backing', kind: 'through_troupe' },
        { label: 'Sales', kind: 'through_troupe' },
        { label: 'AdSense on the shared upload', kind: 'settled_up', receiverId: grace.userId },
      ],
      // The team turns repaying on, so the page shows costs coming back (#143).
      costsRepaidFirst: true,
    });
    for (const member of [grace, linus]) {
      await memory.terms.accept(member, project.id, proposal.version);
    }
    [backing, sales, adsense] = proposal.sources.map(({ key }) => key) as [string, string, string];
    await memory.lifecycle.activate(ada, project.id);
    await enable(ada);
    graceAccount = await enable(grace);
    await enable(linus);
    await registerJobs(
      memory.costJobs,
      [
        fundCostJob,
        settleContributionJob,
        expireContributionCheckoutJob,
        releaseCostJob,
        refundContributionJob,
      ],
      stubJobServices({ contributions: memory.contributions, costReleases: memory.costReleases }),
    );
    await registerJobs(
      memory.payoutJobs,
      [sendPayoutJob, reverseTransferJob],
      stubJobServices({ payouts: memory.payouts }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** The member finishes onboarding: their payout account can receive money. Returns it. */
  async function enable(actor: Actor): Promise<string> {
    const { account } = await memory.payoutAccounts.create(actor, { country: 'CA' });
    stripe.completeOnboarding(account.stripeAccountId);
    await memory.payoutAccounts.refresh(actor);
    return account.stripeAccountId;
  }

  async function refCodeOf(actor: Actor): Promise<string> {
    return (await memory.membershipRepository.get(project.id, actor.userId))!.refCode;
  }

  /** Someone pays, Stripe keeps `feeCents`, and Troupe records it. Returns its charge. */
  async function pay(
    kind: IncomeKind,
    sourceKey: string,
    amountCents: number,
    feeCents: number,
    refCode: string | null = null,
  ): Promise<string> {
    const payment = stripe.pay({
      amountCents,
      feeCents,
      createdAt: clock.now(),
      metadata: paymentMetadata({
        projectId: project.id,
        kind,
        sourceKey,
        originId: null,
        refCode,
      }),
    });
    const outcome = await memory.ledger.recordPayment(payment.id);
    if (outcome.kind === 'skipped') throw new Error(`skipped: ${outcome.reason}`);
    clock.advance({ minutes: 1 });
    return payment.charge!.id;
  }

  /** The member pays their share of a cost on Stripe's page, and Stripe says so. */
  async function payShare(actor: Actor, costId: string): Promise<void> {
    const share = async () => {
      const rows = await memory.contributionRepository.ofCost(costId);
      return rows.find(({ userId }) => userId === actor.userId)!;
    };
    await memory.contributions.checkout(actor, (await share()).id);
    const sessionId = (await share()).checkoutSessionId!;
    stripe.payCheckout(sessionId);
    const type = 'checkout.session.completed';
    const event: StoredStripeEvent = {
      id: `evt_test_${sessionId}`,
      endpoint: 'platform',
      type,
      account: null,
      payload: checkoutEvent(type, sessionId, { mode: 'payment' }).payload,
      createdAt: clock.now(),
      receivedAt: clock.now(),
      status: 'pending',
      attempts: 0,
      lastError: null,
      processedAt: null,
    };
    for (const handler of contributionEventHandlers(memory.contributions)) {
      if (handler.types.includes(event.type)) await handler.handle(event);
    }
  }

  /**
   * Grace books the studio for $300, $100 each, which she buys; Ada and Linus approve it and pay
   * their shares through Troupe, $3.20 of each to Stripe, and the rest goes to Grace.
   */
  async function bookTheStudio(): Promise<void> {
    const task = await memory.tasks.create(grace, project.id, { title: 'Book the studio' });
    const { cost } = await memory.costs.propose(grace, project.id, {
      taskId: task.id,
      purpose: 'Studio rental',
      totalCents: 30_000,
      deadline: new Date(clock.now().getTime() + 14 * 24 * 60 * 60_000),
      shares: [ada, grace, linus].map(({ userId }) => ({ userId, amountCents: 10_000 })),
    });
    clock.advance({ seconds: 1 });
    await memory.costs.approve(ada, project.id, cost.id, { version: 1 });
    clock.advance({ seconds: 1 });
    await memory.costs.approve(linus, project.id, cost.id, { version: 1 });
    await memory.costJobs.drain();
    for (const actor of [ada, linus]) await payShare(actor, cost.id);
    await memory.costJobs.drain();
    expect((await memory.costRepository.get(project.id, cost.id))?.status).toBe('released');
  }

  /** Hands every event the payouts consumer hasn't heard yet to it, each in a unit, in order. */
  async function heard(): Promise<void> {
    const types = payoutsConsumer.types as readonly string[];
    const services = stubJobServices({ payouts: memory.payouts });
    for (const event of identity.store.table<OutboxEvent>('outbox_events').values()) {
      if (heardIds.has(event.id) || !types.includes(event.type)) continue;
      heardIds.add(event.id);
      await memory.unitOfWork.run(() =>
        payoutsConsumer.handle({ ...event, positions: [] }, services),
      );
    }
  }

  /** Ada completes the project, Troupe proposes its payout, and everyone approves it by hand. */
  async function payOut(): Promise<void> {
    await memory.lifecycle.complete(ada, project.id);
    await heard();
    let [view] = (await memory.payouts.list(ada, project.id)).items;
    for (const actor of [ada, grace, linus]) {
      view = await memory.payouts.approve(actor, project.id, view!.payout.id, {
        statementVersion: view!.payout.statementVersion,
      });
      clock.advance({ seconds: 1 });
    }
    // The fake Stripe dates what it does as told.
    stripe.linksExpireAt = clock.now();
    await memory.payoutJobs.drain();
    expect((await memory.payouts.list(ada, project.id)).items[0]?.payout.status).toBe('paid');
  }

  /** A campaign of the project's, funded: two backers' pledges stand, a third was cancelled. */
  async function campaign(): Promise<void> {
    const at = clock.now();
    const funded: Campaign = {
      id: ids.next(),
      projectId: project.id,
      status: 'funded',
      goalCents: 10_000,
      deadline: at,
      sourceKey: backing,
      currency: 'usd',
      launchedAt: at,
      launchedBy: ada.userId,
      collectUntil: at,
      endedAt: at,
      endedBy: null,
      settledAt: at,
      rewards: [],
      version: 1,
      createdBy: ada.userId,
      createdAt: at,
      updatedAt: at,
    };
    const pledge = (status: PledgeStatus, n: number): Pledge => ({
      id: ids.next(),
      campaignId: funded.id,
      rewardId: null,
      amountCents: 5_000,
      email: `backer${String(n)}@example.com`,
      refCode: null,
      status,
      stripeCustomerId: `cus_test_${String(n)}`,
      checkoutSessionId: `cs_test_${String(n)}`,
      checkoutExpiresAt: at,
      setupIntentId: null,
      paymentMethodId: null,
      linkTokenHash: null,
      createdAt: at,
      updatedAt: at,
      activatedAt: at,
      cancelledAt: null,
      paymentIntentId: null,
      paidAt: null,
      chargeFailure: null,
      payCheckoutSessionId: null,
      payCheckoutExpiresAt: null,
      payAttempts: 0,
      refundId: null,
      refundedCents: null,
      endedAt: null,
    });
    await memory.unitOfWork.run(async () => {
      await memory.campaignRepository.insert(funded);
      for (const [n, status] of (['paid', 'paid', 'cancelled'] as const).entries()) {
        await memory.pledgeRepository.insert(pledge(status, n));
      }
    });
  }

  /**
   * The project's money, start to finish:
   * - the studio, $300, $100 a member, paid in and sent to Grace;
   * - two backers through Grace's link, $50 each, $2 to Stripe each;
   * - a buyer through Ada's link, $103, $3 to Stripe;
   * - Grace's AdSense settled up, $209, $5 to Stripe;
   * - the first payout: $400 held, costs repaid first ($100 each), then 50/30/20 of $100;
   * - then $50 of the $103 refunded, which Stripe can't take back from Grace;
   * - then a sale of $103 ($3 to Stripe), and one of $30 ($1) lost to a dispute ($15 fee).
   */
  async function story(): Promise<{ afterPayout: Date }> {
    await bookTheStudio();
    await pay('pledge', backing, 5_000, 200, await refCodeOf(grace));
    await pay('pledge', backing, 5_000, 200, await refCodeOf(grace));
    const bought = await pay('sale', sales, 10_300, 300, await refCodeOf(ada));
    await pay('settle_up', adsense, 20_900, 500);
    await payOut();
    const afterPayout = clock.advance({ minutes: 5 });

    stripe.cantGiveBack.add(graceAccount);
    stripe.linksExpireAt = clock.now();
    stripe.refund(bought, 5_000, { at: clock.now() });
    await memory.ledger.syncCharge(bought);
    await heard();
    await memory.payoutJobs.drain();
    clock.advance({ minutes: 1 });

    await pay('sale', sales, 10_300, 300);
    const lost = await pay('sale', sales, 3_000, 100);
    const dispute = stripe.dispute(lost, { at: clock.now() });
    stripe.closeDispute(lost, dispute, 'lost');
    await memory.ledger.syncCharge(lost);
    await heard();
    await campaign();
    return { afterPayout };
  }

  const none = {
    earnedCents: 0,
    costsRepaidCents: 0,
    sentCents: 0,
    reversedCents: 0,
    waitingCents: 0,
    owedCents: 0,
    costsPaidCents: 0,
    backers: 0,
    backedCents: 0,
    buyers: 0,
    boughtCents: 0,
  };

  describe('the money page', () => {
    it('adds up what came in, what it cost, what everyone earned, and what is held', async () => {
      await story();

      const page = await memory.money.summary(grace, project.id);

      expect(page.sources).toEqual([
        { key: backing, label: 'Backing', kind: 'through_troupe' },
        { key: sales, label: 'Sales', kind: 'through_troupe' },
        { key: adsense, label: 'AdSense on the shared upload', kind: 'settled_up' },
      ]);
      expect(page.currencies.map(({ currency }) => currency)).toEqual(['usd']);
      const [money] = page.currencies;
      const pledges = flow({ payments: 2, grossCents: 10_000, feeCents: 400, netCents: 9_600 });
      const sold = flow({
        payments: 3,
        grossCents: 23_600,
        feeCents: 2_200,
        refundedCents: 5_000,
        disputedCents: 3_000,
        netCents: 13_400,
      });
      const settled = flow({ payments: 1, grossCents: 20_900, feeCents: 500, netCents: 20_400 });
      expect(money?.income).toEqual({
        total: {
          payments: 6,
          grossCents: 54_500,
          feeCents: 3_100,
          refundedCents: 5_000,
          disputedCents: 3_000,
          netCents: 43_400,
        },
        byKind: { pledge: pledges, sale: sold, settle_up: settled },
        bySource: [
          { key: backing, ...pledges },
          { key: sales, ...sold },
          { key: adsense, ...settled },
        ],
      });
      expect(money?.backing).toEqual({ backers: 2, pledgedCents: 10_000 });
      expect(money?.costs).toEqual({
        approved: 1,
        approvedCents: 30_000,
        paidIn: flow({ payments: 2, grossCents: 20_000, feeCents: 640, netCents: 19_360 }),
        releasedCents: 19_360,
        repaidCents: 30_000,
        heldCents: 0,
      });
      expect(money?.held).toEqual({
        totalCents: 6_900,
        costsCents: 0,
        waitingCents: 0,
        toPayOutCents: 6_900,
      });
      // The refund took $50 back of the shares the first payout paid: $25, $15 and $10.
      expect(money?.paidOutCents).toBe(5_000);
      expect(
        money?.payouts.map(({ number, status, statement }) => ({
          number,
          status,
          heldCents: statement.heldCents,
        })),
      ).toEqual([{ number: 1, status: 'paid', heldCents: 40_000 }]);
      expect(money?.members).toEqual([
        {
          ...none,
          userId: ada.userId,
          pay: { kind: 'share', bps: 5_000 },
          earnedCents: 2_500,
          costsRepaidCents: 10_000,
          sentCents: 15_000,
          reversedCents: 2_500,
          costsPaidCents: 10_000,
          buyers: 1,
          boughtCents: 10_300,
        },
        {
          ...none,
          userId: grace.userId,
          pay: { kind: 'share', bps: 3_000 },
          earnedCents: 1_500,
          costsRepaidCents: 10_000,
          sentCents: 13_000,
          owedCents: 1_500,
          costsPaidCents: 10_000,
          backers: 2,
          backedCents: 10_000,
        },
        {
          ...none,
          userId: linus.userId,
          pay: { kind: 'share', bps: 2_000 },
          earnedCents: 1_000,
          costsRepaidCents: 10_000,
          sentCents: 12_000,
          reversedCents: 1_000,
          costsPaidCents: 10_000,
        },
      ]);
      expectBalanced(page);
      expect([...page.people.keys()].sort()).toEqual(
        [ada.userId, grace.userId, linus.userId].sort(),
      );
    });

    it('shows the next payout as Troupe would propose it, what Grace owes coming off hers', async () => {
      await story();

      const [money] = (await memory.money.summary(ada, project.id)).currencies;

      // $100 of sales, less the $16 the dispute took, less the $15 Stripe couldn't take back.
      expect(money?.preview).toMatchObject({
        currency: 'usd',
        heldCents: 6_900,
        lines: [
          { kind: 'share', userId: ada.userId, agreementVersion: 1, cents: 3_450 },
          { kind: 'share', userId: grace.userId, agreementVersion: 1, cents: 2_070 },
          { kind: 'share', userId: linus.userId, agreementVersion: 1, cents: 1_380 },
        ],
        payees: [
          {
            userId: ada.userId,
            grossCents: 3_450,
            recoveredCents: 0,
            transferCents: 3_450,
            costRepaidCents: 0,
          },
          {
            userId: grace.userId,
            grossCents: 2_070,
            recoveredCents: 1_500,
            transferCents: 570,
            costRepaidCents: 0,
          },
          {
            userId: linus.userId,
            grossCents: 1_380,
            recoveredCents: 0,
            transferCents: 1_380,
            costRepaidCents: 0,
          },
        ],
      });
      const proposed = await memory.payouts.propose(ada, project.id);
      expect(proposed.payout.statement).toEqual(money?.preview);

      // While it waits for approval, it is the next payout.
      const waiting = await memory.money.summary(ada, project.id);
      expect(waiting.currencies[0]?.payouts.map(({ number }) => number)).toEqual([2, 1]);
      expect(waiting.currencies[0]?.preview).toBeNull();
      expect(waiting.currencies[0]?.held.toPayOutCents).toBe(6_900);

      // Paid, Grace owes nothing, and the $15 kept from her goes out to everyone next.
      let view = proposed;
      for (const actor of [ada, grace, linus]) {
        view = await memory.payouts.approve(actor, project.id, view.payout.id, {
          statementVersion: view.payout.statementVersion,
        });
      }
      await memory.payoutJobs.drain();
      const paid = await memory.money.summary(ada, project.id);
      const [after] = paid.currencies;
      expect(after?.payouts.map(({ status }) => status)).toEqual(['paid', 'paid']);
      expect(after?.held).toEqual({
        totalCents: 1_500,
        costsCents: 0,
        waitingCents: 0,
        toPayOutCents: 1_500,
      });
      expect(after?.preview?.payees.map(({ transferCents }) => transferCents)).toEqual([
        750, 450, 300,
      ]);
      expect(after?.paidOutCents).toBe(11_900);
      expect(after?.members.find(({ userId }) => userId === grace.userId)).toMatchObject({
        earnedCents: 3_570,
        sentCents: 13_570,
        owedCents: 0,
      });
      expectBalanced(paid);
    });

    it('narrows what moved to a range, and keeps what is held as it is now', async () => {
      const { afterPayout } = await story();

      const page = await memory.money.summary(ada, project.id, { from: afterPayout, to: null });

      const [money] = page.currencies;
      const sold = {
        payments: 2,
        grossCents: 13_300,
        feeCents: 1_900,
        refundedCents: 5_000,
        disputedCents: 3_000,
        netCents: 3_400,
      };
      expect(money?.income.total).toEqual(sold);
      expect(money?.income.byKind).toEqual({ pledge: NO_FLOW, sale: sold, settle_up: NO_FLOW });
      expect(money?.costs).toEqual({
        approved: 0,
        approvedCents: 0,
        paidIn: NO_FLOW,
        releasedCents: 0,
        repaidCents: 0,
        heldCents: 0,
      });
      expect(money?.payouts).toEqual([]);
      expect(money?.paidOutCents).toBe(-5_000);
      expect(money?.held.totalCents).toBe(6_900);
      expect(money?.preview?.heldCents).toBe(6_900);
      expect(money?.members).toEqual([
        {
          ...none,
          userId: ada.userId,
          pay: { kind: 'share', bps: 5_000 },
          earnedCents: -2_500,
          reversedCents: 2_500,
        },
        {
          ...none,
          userId: grace.userId,
          pay: { kind: 'share', bps: 3_000 },
          earnedCents: -1_500,
          owedCents: 1_500,
        },
        {
          ...none,
          userId: linus.userId,
          pay: { kind: 'share', bps: 2_000 },
          earnedCents: -1_000,
          reversedCents: 1_000,
        },
      ]);
      expect(page.range).toEqual({ from: afterPayout, to: null });

      await expect(
        memory.money.summary(ada, project.id, { from: afterPayout, to: afterPayout }),
      ).rejects.toMatchObject({ code: 'invalid_filter' });
    });

    it('lists every currency money moved in, nothing named but by its sources', async () => {
      const page = await memory.money.summary(ada, project.id);
      expect(page.currencies).toHaveLength(1);
      expect(page.currencies[0]).toMatchObject({
        currency: 'usd',
        income: { total: NO_FLOW },
        backing: null,
        held: { totalCents: 0, costsCents: 0, waitingCents: 0, toPayOutCents: 0 },
        payouts: [],
        preview: null,
      });
      expect(page.currencies[0]?.members.map(({ userId }) => userId)).toEqual([
        ada.userId,
        grace.userId,
        linus.userId,
      ]);

      // A key no version of the terms names, such as one Stripe's metadata kept from elsewhere.
      const unknown = '00000000-0000-7000-8000-0000000000ff';
      await pay('sale', unknown, 2_500, 103);
      const later = await memory.money.summary(ada, project.id);
      expect(later.sources.at(-1)).toEqual({ key: unknown, label: unknown, kind: null });
      expect(later.currencies[0]?.income.bySource.at(-1)).toMatchObject({
        key: unknown,
        grossCents: 2_500,
      });
    });

    it("shows each month a settled-up source's receiver declared and paid in, to the cent (#100)", async () => {
      clock.set('2027-05-10T10:00:00.000Z');
      const declare = async (month: string, amountCents: number) =>
        (
          await memory.settleUps.declare(grace, project.id, {
            sourceKey: adsense,
            month,
            amountCents,
          })
        ).settleUp;
      await declare('2027-03', 0);
      clock.advance({ minutes: 1 });
      const april = await declare('2027-04', 41_250);
      clock.advance({ minutes: 1 });
      const paidAt = clock.now();
      const { checkoutUrl } = await memory.settleUps.pay(grace, project.id, april.id);
      const sessionId = checkoutIdOf(checkoutUrl);
      const paymentIntentId = stripe.payCheckout(sessionId, { feeCents: 1_226 });
      await memory.ledger.recordPayment(paymentIntentId);
      await memory.settleUps.syncCheckout(sessionId);
      clock.advance({ minutes: 1 });
      const dropped = await declare('2027-05', 5_000);
      await memory.settleUps.cancel(grace, project.id, dropped.id);
      await declare('2027-05', 9_900);

      const page = await memory.money.summary(ada, project.id);
      const usd = page.currencies[0]!;
      const month = (at: string, declaredCents: number, paidCents: number) => ({
        sourceKey: adsense,
        month: at,
        userId: grace.userId,
        declarations: 1,
        declaredCents,
        paidCents,
      });
      expect(usd.settleUps).toEqual([
        month('2027-03', 0, 0),
        month('2027-04', 41_250, 41_250),
        month('2027-05', 9_900, 0),
      ]);
      // What was paid in is income of its source, as the ledger recorded it, and is held to split.
      expect(usd.income.bySource.find(({ key }) => key === adsense)).toMatchObject({
        payments: 1,
        grossCents: 41_250,
        feeCents: 1_226,
      });
      expect(usd.income.byKind.settle_up.grossCents).toBe(41_250);
      expectBalanced(page);

      // Up to the moment April's was paid in, it is declared, not paid.
      const before = await memory.money.summary(ada, project.id, { from: null, to: paidAt });
      expect(before.currencies[0]?.settleUps).toEqual([
        month('2027-03', 0, 0),
        month('2027-04', 41_250, 0),
      ]);
    });

    it('is for everyone working in the project and their agents, not those still joining', async () => {
      const kay = await signIn('kay');
      await addMember(memory, project.id, kay.userId, 'joining');
      const stranger = await signIn('stranger');

      await expect(memory.money.summary(agent(linus), project.id)).resolves.toMatchObject({
        projectId: project.id,
      });
      await expect(memory.money.summary(kay, project.id)).rejects.toBeInstanceOf(Forbidden);
      await expect(memory.money.summary(stranger, project.id)).rejects.toBeInstanceOf(NotFound);
    });
  });

  describe('the CSV file', () => {
    it('has a row per figure, amounts in dollars and people by name', async () => {
      await story();

      const csv = await memory.money.csv(ada, project.id);
      const page = await memory.money.summary(ada, project.id);
      const lines = csv.split('\r\n');
      const name = (actor: Actor) => page.people.get(actor.userId)!.displayName;

      expect(lines[0]).toBe('currency,section,item,person,handle,metric,value');
      expect(lines).toContain('usd,income,All income,,,net,434.00');
      expect(lines).toContain('usd,source,Backing,,,gross,100.00');
      expect(lines).toContain('usd,costs,Repaid by payouts,,,total,300.00');
      expect(lines).toContain('usd,payouts,Payout 1,,,paid_out,400.00');
      expect(lines.filter((line) => line.startsWith(`usd,members,Member,${name(grace)},`))).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/,pay,30%$/),
          expect.stringMatching(/,owed,15\.00$/),
          expect.stringMatching(/,backers,2$/),
        ]),
      );
    });
  });

  describe('earnings', () => {
    it("adds up a person's own money in every project that paid them", async () => {
      await story();

      const mine = {
        currency: 'usd',
        earnedCents: 1_500,
        costsRepaidCents: 10_000,
        sentCents: 13_000,
        reversedCents: 0,
        waitingCents: 0,
        owedCents: 1_500,
      };
      expect(await memory.money.earnings(grace)).toEqual({
        totals: [mine],
        projects: [{ project: { id: project.id, title: 'Night Market' }, money: [mine] }],
      });
      expect(await memory.money.earnings(await signIn('stranger'))).toEqual({
        totals: [],
        projects: [],
      });
      await expect(memory.money.earnings(agent(grace))).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
    });
  });

  describe('an export of it (#58)', () => {
    /** Grace's own things in Troupe, beyond the money: one of each part of her archive. */
    async function graceKeepsBusy(): Promise<void> {
      const { user } = await identity.profiles.updateProfile(grace, 1, {
        bio: 'I book studios.',
        niches: ['film', 'music'],
        timezone: 'America/Toronto',
      });
      await identity.profiles.replaceSocialLinks(grace, user.version, [
        { platform: 'youtube', url: 'https://youtube.com/@grace' },
      ]);
      await memory.notifications.updatePreferences(grace, [
        { type: 'mentioned', inApp: true, email: false },
      ]);
      const [general] = await memory.chat.channels(grace, project.id);
      await memory.chat.post(grace, project.id, general!.channel.id, { body: 'Studio is booked.' });
      const task = await memory.tasks.create(ada, project.id, {
        title: 'Cut the trailer',
        assigneeId: grace.userId,
        requiresReview: true,
      });
      await memory.submissions.submit(grace, project.id, task.id, {
        note: 'First cut.',
        links: ['https://vimeo.com/1'],
      });
      await memory.settleUps.declare(grace, project.id, {
        sourceKey: adsense,
        month: '2027-03',
        amountCents: 1_200,
        links: ['https://studio.youtube.com/report'],
        note: 'March so far.',
      });
      await memory.agentTokens.create(grace, { name: 'Studio laptop' });
      // Lights Linus would buy: Grace pays her share, then the cost is called off and refunded.
      const rig = await memory.tasks.create(linus, project.id, { title: 'Rig the lights' });
      const { cost: lights } = await memory.costs.propose(linus, project.id, {
        taskId: rig.id,
        purpose: 'Lights',
        totalCents: 6_000,
        deadline: new Date(clock.now().getTime() + 14 * 24 * 60 * 60_000),
        shares: [ada, grace, linus].map(({ userId }) => ({ userId, amountCents: 2_000 })),
      });
      for (const actor of [ada, grace]) {
        await memory.costs.approve(actor, project.id, lights.id, { version: 1 });
      }
      await memory.costJobs.drain();
      await payShare(grace, lights.id);
      await memory.costs.cancel(linus, project.id, lights.id, { reason: 'We can borrow some.' });
      await memory.costJobs.drain();
      const { project: album } = await memory.projects.create(linus, {
        title: 'Album',
        description: 'Ten songs.',
      });
      const singer = await memory.roles.create(linus, album.id, {
        title: 'Singer',
        pay: { kind: 'credit' },
      });
      const { url } = await memory.pages.open(linus, album.id);
      await memory.applications.apply(grace, (url ?? '').split('/p/')[1]!, {
        roleId: singer.id,
        videoUrl: 'https://youtu.be/grace-sings',
        answers: [],
        sampleLinks: ['https://soundcloud.com/grace'],
        adultConfirmed: false,
      });
      clock.advance({ minutes: 1 });
    }

    it('holds all that Troupe keeps of a member, as its golden file has it', async () => {
      await registerJobs(
        memory.privacyJobs,
        [buildDataExportJob],
        stubJobServices({ dataExports: memory.dataExports }),
      );
      await graceKeepsBusy();
      await story();
      const { dataExport } = await memory.dataExports.request(grace);
      // Her security log, as its consumer of every event would have kept it.
      for (const event of await memory.relayActivity()) {
        await memory.unitOfWork.run(() => memory.securityEvents.record(event));
      }
      await memory.privacyJobs.drain();

      const { archive } = await memory.dataExports.download(grace, dataExport.id);
      const parsed = JSON.parse(archive) as Record<string, unknown[]>;
      // Every part has something in it, so the golden file shows each one's shape.
      for (const [part, value] of Object.entries(parsed)) {
        if (Array.isArray(value)) expect(value, part).not.toEqual([]);
      }
      expect(parsed.earnings).toEqual(
        JSON.parse(JSON.stringify(await memory.money.earnings(grace))),
      );
      // A token's prefix is random, so the file has a stand-in for it.
      const [{ prefix }] = parsed.agentTokens as [{ prefix: string }];
      const text = `${JSON.stringify(parsed, null, 2)}\n`.replaceAll(prefix, 'abcd2345');
      // Generated: `vitest run -u` writes it again, and a review reads what changed.
      await expect(text).toMatchFileSnapshot('__golden__/data-export.json');
    });
  });
});
