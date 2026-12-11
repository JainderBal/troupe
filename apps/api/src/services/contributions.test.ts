import { beforeEach, describe, expect, it } from 'vitest';
import type { Contribution } from '../domain/contributions.js';
import type { Cost, CostShareInput } from '../domain/costs.js';
import { InvalidState } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
} from '../jobs/contributions.js';
import { refundContributionJob } from '../jobs/costs.js';
import { registerJobs } from '../jobs/definition.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { cardFee, checkoutEvent, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { contributionEventHandlers } from './contributions.js';

/** An id no share has. */
const UNKNOWN = '00000000-0000-7000-8000-000000000000';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const devEmail = (name: string) => `${name}@dev.troupe.localhost`;
const START = '2026-12-10T10:00:00.000Z';

describe('ContributionService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member, who created the task and buys the studio. */
  let grace: Actor;
  /** A member. */
  let linus: Actor;
  /** In Toronto, five hours behind UTC in December. */
  let project: Project;
  /** Grace's task: booking the studio. */
  let task: Task;

  beforeEach(async () => {
    clock = new FixedClock(START);
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    stripe = new FakePayments();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across three channels.',
      timezone: 'America/Toronto',
    }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, linus.userId);
    await agree([grace, linus]);
    await memory.lifecycle.activate(ada, project.id);
    task = await memory.tasks.create(grace, project.id, { title: 'Book the studio' });
    await registerJobs(
      memory.costJobs,
      [fundCostJob, settleContributionJob, expireContributionCheckoutJob],
      stubJobServices({ contributions: memory.contributions }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function agent(actor: Actor): Actor {
    return { userId: actor.userId, via: 'claude_code', projectId: project.id };
  }

  /** Ada proposes terms naming `members` besides her, and all of them accept. */
  async function agree(members: readonly Actor[]): Promise<void> {
    const share = Math.floor(10_000 / (members.length + 1));
    const proposal = await memory.terms.propose(ada, project.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 10_000 - share * members.length },
        ...members.map(({ userId }) => ({ userId, bps: share })),
      ],
    });
    for (const member of members) await memory.terms.accept(member, project.id, proposal.version);
  }

  /** The error `work` fails with. */
  async function failure(work: () => Promise<unknown>): Promise<unknown> {
    try {
      await work();
    } catch (error) {
      return error;
    }
    throw new Error('It did not fail.');
  }

  /** $100 each of $300, in the order everyone joined. */
  function thirds(): CostShareInput[] {
    return [ada, grace, linus].map(({ userId }) => ({ userId, amountCents: 10_000 }));
  }

  /** Grace proposes the studio, two weeks to pay, which she buys; Ada and Linus approve it. */
  async function approve(shares: CostShareInput[] = thirds()): Promise<Cost> {
    const { cost } = await memory.costs.propose(grace, project.id, {
      taskId: task.id,
      purpose: 'Studio rental',
      totalCents: shares.reduce((sum, { amountCents }) => sum + (amountCents ?? 0), 0),
      deadline: new Date(clock.now().getTime() + 14 * DAY),
      shares,
    });
    clock.advance({ seconds: 1 });
    await memory.costs.approve(ada, project.id, cost.id, { version: 1 });
    clock.advance({ seconds: 1 });
    return (await memory.costs.approve(linus, project.id, cost.id, { version: 1 })).cost;
  }

  /** The cost approved, and its shares asked for by its job. */
  async function collecting(shares?: CostShareInput[]): Promise<Cost> {
    const cost = await approve(shares);
    await memory.costJobs.drain();
    return costNow(cost.id);
  }

  async function costNow(costId: string): Promise<Cost> {
    return (await memory.costRepository.get(project.id, costId))!;
  }

  async function shareOf(actor: Actor, cost: Pick<Cost, 'id'>): Promise<Contribution> {
    const rows = await memory.contributionRepository.ofCost(cost.id);
    const share = rows.find(({ userId }) => userId === actor.userId);
    if (share === undefined) throw new Error('no such share');
    return share;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  function stripeEvent(
    type: string,
    payload: Record<string, unknown>,
    endpoint: StoredStripeEvent['endpoint'] = 'platform',
  ): StoredStripeEvent {
    return {
      id: `evt_test_${type}`,
      endpoint,
      type,
      account: null,
      payload,
      createdAt: clock.now(),
      receivedAt: clock.now(),
      status: 'pending',
      attempts: 0,
      lastError: null,
      processedAt: null,
    };
  }

  function checkoutWebhook(sessionId: string, mode = 'payment'): StoredStripeEvent {
    const type = 'checkout.session.completed';
    return stripeEvent(type, checkoutEvent(type, sessionId, { mode }).payload);
  }

  async function deliver(event: StoredStripeEvent): Promise<void> {
    for (const handler of contributionEventHandlers(memory.contributions)) {
      if (handler.types.includes(event.type)) await handler.handle(event);
    }
  }

  /** The member opens their pay link: the Checkout it hands out. */
  async function open(actor: Actor, cost: Pick<Cost, 'id'>): Promise<string> {
    const share = await shareOf(actor, cost);
    await memory.contributions.checkout(actor, share.id);
    return (await shareOf(actor, cost)).checkoutSessionId!;
  }

  /** The member pays their share on Stripe's page, and Stripe says so. Returns the payment. */
  async function pay(
    actor: Actor,
    cost: Pick<Cost, 'id'>,
    options: { readonly feeCents?: number | null } = {},
  ): Promise<string> {
    const sessionId = await open(actor, cost);
    const paymentIntentId = stripe.payCheckout(sessionId, options);
    await deliver(checkoutWebhook(sessionId));
    return paymentIntentId;
  }

  async function ledger() {
    const entries = await memory.ledgerRepository.list(project.id, {
      from: null,
      to: null,
      before: null,
      limit: 100,
    });
    return entries
      .map(({ kind, cents, currency, incomeId, memberId }) => ({
        kind,
        cents,
        currency,
        incomeId,
        memberId,
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.cents - b.cents);
  }

  describe('asking for the shares', () => {
    it('asks everyone with a share but the buyer once everyone approved, and the cost collects', async () => {
      const cost = await approve();
      expect(cost.status).toBe('approved');
      expect(await memory.contributionRepository.ofCost(cost.id)).toEqual([]);

      expect(await memory.costJobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
      const at = new Date('2026-12-10T10:00:02.000Z');
      expect(await costNow(cost.id)).toMatchObject({
        status: 'funding',
        fundedAt: null,
        updatedAt: at,
      });
      const asked = await memory.contributionRepository.ofCost(cost.id);
      expect(asked).toEqual([
        expect.objectContaining({
          userId: ada.userId,
          amountCents: 10_000,
          currency: 'usd',
          status: 'requested',
          createdAt: at,
        }),
        expect.objectContaining({ userId: linus.userId, amountCents: 10_000 }),
      ]);
      expect(events('cost.funding')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: { costId: cost.id, version: 1, contributions: 2 },
        },
      ]);
      expect(events('contribution.requested')).toEqual(
        [ada, linus].map((member, index) => ({
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'users', userIds: [member.userId] },
          payload: {
            costId: cost.id,
            contributionId: asked[index]!.id,
            userId: member.userId,
            purpose: 'Studio rental',
            amountCents: 10_000,
            currency: 'usd',
            deadline: '2026-12-24T10:00:00.000Z',
            payBy: '2026-12-24',
          },
        })),
      );

      // Asked once, however often it runs.
      await memory.contributions.fund(project.id, cost.id);
      expect(await memory.contributionRepository.ofCost(cost.id)).toHaveLength(2);
      expect(events('contribution.requested')).toHaveLength(2);
    });

    it('tells each of them in the app and by email, the owner who created the project too', async () => {
      const cost = await collecting();
      await memory.relayEvents();

      for (const member of [ada, linus]) {
        const page = await memory.notifications.list(member, { limit: 100 });
        const share = await shareOf(member, cost);
        expect(
          page.items
            .filter(({ notification }) => notification.type === 'contribution_requested')
            .map(({ notification: { data }, actor }) => ({ data, actor })),
        ).toEqual([
          {
            data: {
              costId: cost.id,
              contributionId: share.id,
              purpose: 'Studio rental',
              amountCents: 10_000,
              currency: 'usd',
              payBy: '2026-12-24',
            },
            actor: null,
          },
        ]);
      }
      const grace_ = await memory.notifications.list(grace, { limit: 100 });
      expect(grace_.items.map(({ notification }) => notification.type)).not.toContain(
        'contribution_requested',
      );
      const mails = (await memory.mail.email.mailbox()).filter(
        ({ template }) => template === 'contribution-requested',
      );
      expect(mails.map(({ to }) => to).sort()).toEqual([devEmail('ada'), devEmail('linus')]);
      expect(mails[0]?.subject).toBe('Pay your $100.00 share for Night Market');
      expect(mails[0]?.text).toContain(`${TEST_WEB_ORIGIN}/contributions`);
      expect(mails[0]?.text).toContain('Studio rental');
    });

    it('funds a cost at once when nobody but its buyer pays any of it', async () => {
      const cost = await collecting([
        { userId: ada.userId, amountCents: 0 },
        { userId: grace.userId, amountCents: 30_000 },
        { userId: linus.userId, amountCents: 0 },
      ]);
      expect(cost).toMatchObject({ status: 'funded', fundedAt: cost.updatedAt });
      expect(await memory.contributionRepository.ofCost(cost.id)).toEqual([]);
      expect(events('cost.funded')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            version: 1,
            totalCents: 30_000,
            currency: 'usd',
            buyerId: grace.userId,
          },
        },
      ]);
      expect(events('cost.funding')).toEqual([]);
    });

    it("asks for the shares of a cost whose job never ran, ten minutes after it's approved", async () => {
      const cost = await approve();
      clock.advance({ minutes: 9 });
      await memory.contributions.sweep();
      expect((await costNow(cost.id)).status).toBe('approved');

      clock.advance({ minutes: 1 });
      await memory.contributions.sweep();
      expect((await costNow(cost.id)).status).toBe('funding');
      await memory.costJobs.drain();
      expect(await memory.contributionRepository.ofCost(cost.id)).toHaveLength(2);
    });
  });

  describe('paying a share', () => {
    it("opens a Checkout for the member alone, grouped with the cost's transfers", async () => {
      const cost = await collecting();
      const share = await shareOf(ada, cost);
      const checkout = await memory.contributions.checkout(ada, share.id);

      const sessionId = (await shareOf(ada, cost)).checkoutSessionId!;
      expect(checkout).toEqual({
        url: `https://checkout.stripe.test/c/pay/${sessionId}`,
        expiresAt: new Date(clock.now().getTime() + DAY),
      });
      const ids = { troupe_contribution_id: share.id, troupe_cost_id: cost.id };
      expect(stripe.paymentCheckout(sessionId)).toMatchObject({
        status: 'open',
        customerId: null,
        amountCents: 10_000,
        currency: 'usd',
        description: 'Share of Studio rental',
        // Back to the cost, whose task they chipped in from (#151).
        successUrl: `${TEST_WEB_ORIGIN}/projects/${project.id}/costs/${cost.id}?paid=1`,
        cancelUrl: `${TEST_WEB_ORIGIN}/projects/${project.id}/costs/${cost.id}`,
        expiresAt: checkout.expiresAt,
        metadata: ids,
        paymentMetadata: ids,
        transferGroup: `cost_${cost.id}`,
      });
      expect(await shareOf(ada, cost)).toMatchObject({
        payAttempts: 1,
        checkoutExpiresAt: checkout.expiresAt,
      });
    });

    it('hands out the same Checkout while it stays open, and a new one, ending the old, near its end', async () => {
      const cost = await collecting();
      const share = await shareOf(ada, cost);
      const first = await memory.contributions.checkout(ada, share.id);
      const firstId = (await shareOf(ada, cost)).checkoutSessionId!;

      clock.advance({ hours: 23 });
      expect(await memory.contributions.checkout(ada, share.id)).toEqual(first);
      expect(stripe.calls.filter((call) => call.startsWith('createPaymentCheckout'))).toHaveLength(
        1,
      );

      clock.advance({ minutes: 31 });
      const second = await memory.contributions.checkout(ada, share.id);
      const secondId = (await shareOf(ada, cost)).checkoutSessionId!;
      expect(secondId).not.toBe(firstId);
      expect(second.url).toBe(`https://checkout.stripe.test/c/pay/${secondId}`);
      expect(stripe.paymentCheckout(firstId).status).toBe('expired');
      expect((await shareOf(ada, cost)).payAttempts).toBe(2);

      // One Stripe ended early is replaced as well.
      await stripe.expireCheckoutSession(secondId);
      await memory.contributions.checkout(ada, share.id);
      expect((await shareOf(ada, cost)).checkoutSessionId).not.toBe(secondId);
    });

    it('keeps one Checkout open when the pay link is opened twice at once', async () => {
      const cost = await collecting();
      const share = await shareOf(ada, cost);
      const results = await Promise.allSettled([
        memory.contributions.checkout(ada, share.id),
        memory.contributions.checkout(ada, share.id),
      ]);
      const kept = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
      const refused = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason as unknown] : [],
      );
      expect(kept).toHaveLength(1);
      expect(refused).toEqual([expect.objectContaining({ code: 'contribution_changed' })]);
      const sessionId = (await shareOf(ada, cost)).checkoutSessionId!;
      expect(kept[0]?.url).toBe(`https://checkout.stripe.test/c/pay/${sessionId}`);
      const open = [...stripe.paymentCheckouts.values()].filter(({ status }) => status === 'open');
      expect(open.map(({ id }) => id)).toEqual([sessionId]);
    });

    it('opens one for no one else, no agent, and a share no longer to pay', async () => {
      const cost = await collecting();
      const share = await shareOf(ada, cost);
      for (const [actor, id] of [
        [linus, share.id],
        [grace, share.id],
        [ada, UNKNOWN],
      ] as const) {
        expect(await failure(() => memory.contributions.checkout(actor, id))).toMatchObject({
          code: 'contribution_not_found',
        });
      }
      expect(
        await failure(() => memory.contributions.checkout(agent(ada), share.id)),
      ).toMatchObject({ code: 'agent_not_allowed' });
      clock.set(cost.deadline);
      expect(await failure(() => memory.contributions.checkout(ada, share.id))).toMatchObject({
        code: 'cost_deadline_passed',
      });
      expect(stripe.calls.filter((call) => call.startsWith('createPaymentCheckout'))).toEqual([]);
    });

    it('opens none while payments are off', async () => {
      const off = createMemoryProjects(
        identity,
        { clock, ids: new SequentialIds(), logger: new MemoryLogger() },
        { payments: null },
      );
      const cost = await collecting();
      const share = await shareOf(ada, cost);
      expect(await failure(() => off.contributions.checkout(ada, share.id))).toMatchObject({
        code: 'stripe_off',
      });
    });

    it('records a share paid through Checkout once, and funds the cost exactly once, with the last', async () => {
      const cost = await collecting();
      const paymentIntentId = await pay(ada, cost);
      const paid = await shareOf(ada, cost);
      expect(paid).toMatchObject({ status: 'paid', paymentIntentId, paidAt: clock.now() });
      expect((await costNow(cost.id)).status).toBe('funding');
      expect(events('contribution.paid')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            contributionId: paid.id,
            userId: ada.userId,
            amountCents: 10_000,
            currency: 'usd',
          },
        },
      ]);

      // Stripe says so again: nothing more happens.
      await deliver(checkoutWebhook(paid.checkoutSessionId!));
      expect(events('contribution.paid')).toHaveLength(1);
      expect(await failure(() => memory.contributions.checkout(ada, paid.id))).toMatchObject({
        code: 'contribution_paid',
      });

      clock.advance({ minutes: 5 });
      await pay(linus, cost);
      expect(await costNow(cost.id)).toMatchObject({ status: 'funded', fundedAt: clock.now() });
      expect(events('cost.funded')).toEqual([
        expect.objectContaining({ actorId: linus.userId, via: 'system' }),
      ]);
      expect(await memory.costs.get(grace, project.id, cost.id)).toMatchObject({
        contributions: [
          { userId: ada.userId, amountCents: 10_000, status: 'paid', paidAt: paid.paidAt },
          { userId: linus.userId, amountCents: 10_000, status: 'paid', paidAt: clock.now() },
        ],
      });
    });

    it('takes a payment that Stripe confirms later, and leaves other Checkouts alone', async () => {
      const cost = await collecting();
      const sessionId = await open(ada, cost);
      const paymentIntentId = stripe.payCheckout(sessionId);
      const event = stripeEvent(
        'checkout.session.async_payment_succeeded',
        checkoutEvent('checkout.session.completed', sessionId, { mode: 'payment' }).payload,
      );
      await deliver(stripeEvent(event.type, event.payload, 'connect'));
      await deliver(checkoutWebhook(sessionId, 'setup'));
      expect((await shareOf(ada, cost)).status).toBe('requested');

      await deliver(event);
      expect(await shareOf(ada, cost)).toMatchObject({ status: 'paid', paymentIntentId });

      // A pledge's Checkout, or one Stripe doesn't know, names no share.
      const other = await stripe.createPaymentCheckout({
        customerId: null,
        amountCents: 2_500,
        currency: 'usd',
        description: 'Pledge',
        successUrl: TEST_WEB_ORIGIN,
        cancelUrl: TEST_WEB_ORIGIN,
        expiresAt: new Date(clock.now().getTime() + DAY),
        metadata: { troupe_pledge_id: UNKNOWN },
        paymentMetadata: {},
        idempotencyKey: 'pledge',
      });
      stripe.payCheckout(other.id);
      await deliver(checkoutWebhook(other.id));
      await deliver(checkoutWebhook('cs_unknown'));
      expect(events('contribution.paid')).toHaveLength(1);
    });

    it('refuses a new pay link once the open one is paid, as Stripe confirms it', async () => {
      const cost = await collecting();
      const sessionId = await open(ada, cost);
      stripe.payCheckout(sessionId);
      // The webhook hasn't come: asking again finds the Checkout complete, and records it.
      expect(
        await failure(async () =>
          memory.contributions.checkout(ada, (await shareOf(ada, cost)).id),
        ),
      ).toMatchObject({ code: 'contribution_paid' });
      expect((await shareOf(ada, cost)).status).toBe('paid');
    });

    it("says Stripe is confirming a Checkout completed but not paid yet, which ending it doesn't stop", async () => {
      const cost = await collecting();
      const sessionId = await open(ada, cost);
      const checkout = stripe.paymentCheckout(sessionId);
      stripe.paymentCheckouts.set(sessionId, { ...checkout, status: 'complete' });
      clock.advance({ hours: 23, minutes: 31 });
      expect(
        await failure(async () =>
          memory.contributions.checkout(ada, (await shareOf(ada, cost)).id),
        ),
      ).toMatchObject({ code: 'contribution_processing' });
      expect((await shareOf(ada, cost)).status).toBe('requested');
    });
  });

  describe('settling payments', () => {
    it("records each share's payment and Stripe's fee in the ledger once Stripe settles it", async () => {
      const cost = await collecting();
      const paymentIntentId = await pay(ada, cost, { feeCents: null });
      expect(await memory.costJobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
      expect(await ledger()).toEqual([]);

      const chargeId = (await stripe.retrievePayment(paymentIntentId))!.charge!.id;
      stripe.settle(chargeId, cardFee(10_000));
      clock.advance({ minutes: 1 });
      expect(await memory.costJobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
      const entry = { currency: 'usd', incomeId: null, memberId: ada.userId };
      expect(await ledger()).toEqual([
        { kind: 'cost_contribution', cents: 10_000, ...entry },
        { kind: 'fee', cents: -cardFee(10_000), ...entry },
      ]);
      expect(await shareOf(ada, cost)).toMatchObject({ chargeId, feeCents: cardFee(10_000) });

      // Settling again changes nothing.
      await memory.contributions.settle((await shareOf(ada, cost)).id, paymentIntentId);
      expect(await ledger()).toHaveLength(2);
    });

    it("refunds a payment the share didn't need, less Stripe's fee, once", async () => {
      const cost = await collecting();
      const first = await pay(ada, cost);
      const share = await shareOf(ada, cost);
      // A second Checkout for the same share, paid as well.
      const stray = await stripe.createPaymentCheckout({
        customerId: null,
        amountCents: 10_000,
        currency: 'usd',
        description: 'Share of Studio rental',
        successUrl: TEST_WEB_ORIGIN,
        cancelUrl: TEST_WEB_ORIGIN,
        expiresAt: new Date(clock.now().getTime() + DAY),
        metadata: { troupe_contribution_id: share.id, troupe_cost_id: cost.id },
        paymentMetadata: { troupe_contribution_id: share.id, troupe_cost_id: cost.id },
        idempotencyKey: 'stray',
      });
      const second = stripe.payCheckout(stray.id);
      await deliver(checkoutWebhook(stray.id));
      expect(await shareOf(ada, cost)).toMatchObject({ status: 'paid', paymentIntentId: first });
      expect(events('contribution.paid')).toHaveLength(1);

      expect(await memory.costJobs.drain()).toEqual({ completed: 2, retried: 0, failed: 0 });
      const back = 10_000 - cardFee(10_000);
      expect(stripe.calls.filter((call) => call.startsWith('refundPayment'))).toEqual([
        `refundPayment ${second}`,
      ]);
      const secondCharge = (await stripe.retrieveCharge(
        (await stripe.retrievePayment(second))!.charge!.id,
      ))!;
      expect(secondCharge.refundedCents).toBe(back);
      const entry = { currency: 'usd', incomeId: null, memberId: ada.userId };
      expect(await ledger()).toEqual([
        { kind: 'cost_contribution', cents: 10_000, ...entry },
        { kind: 'cost_contribution', cents: 10_000, ...entry },
        { kind: 'fee', cents: -cardFee(10_000), ...entry },
        { kind: 'fee', cents: -cardFee(10_000), ...entry },
        { kind: 'refund', cents: -back, ...entry },
      ]);

      await memory.contributions.settle(share.id, second);
      expect(stripe.calls.filter((call) => call.startsWith('refundPayment'))).toHaveLength(1);
      expect(await ledger()).toHaveLength(5);
    });

    it('waits for Stripe to settle the refund, and refunds nothing of a disputed payment', async () => {
      const cost = await collecting();
      await pay(ada, cost);
      const share = await shareOf(ada, cost);
      const stray = (key: string) =>
        stripe.createPaymentCheckout({
          customerId: null,
          amountCents: 10_000,
          currency: 'usd',
          description: 'Share of Studio rental',
          successUrl: TEST_WEB_ORIGIN,
          cancelUrl: TEST_WEB_ORIGIN,
          expiresAt: new Date(clock.now().getTime() + DAY),
          metadata: { troupe_contribution_id: share.id, troupe_cost_id: cost.id },
          paymentMetadata: {},
          idempotencyKey: key,
        });
      const disputed = stripe.payCheckout((await stray('disputed')).id);
      stripe.dispute((await stripe.retrievePayment(disputed))!.charge!.id);
      await memory.contributions.settle(share.id, disputed);
      expect(stripe.calls.filter((call) => call.startsWith('refundPayment'))).toEqual([]);

      const pending = stripe.payCheckout((await stray('pending')).id);
      const chargeId = (await stripe.retrievePayment(pending))!.charge!.id;
      stripe.refund(chargeId, 1_000, { moved: false });
      expect(await failure(() => memory.contributions.settle(share.id, pending))).toMatchObject({
        message: expect.stringContaining("hasn't settled the refund") as string,
      });

      // Neither a payment that didn't succeed, nor a share that isn't there, is settled.
      const failed = stripe.pay({ amountCents: 10_000, status: 'requires_payment_method' });
      await memory.contributions.settle(share.id, failed.id);
      await memory.contributions.settle(UNKNOWN, pending);
      expect(stripe.calls.filter((call) => call.startsWith('refundPayment'))).toEqual([
        `refundPayment ${pending}`,
      ]);
    });
  });

  describe('a cost that ends', () => {
    it('stops asking for the unpaid shares, ends their Checkouts, and leaves paid ones paid', async () => {
      const cost = await collecting();
      await pay(ada, cost);
      const linusSession = await open(linus, cost);
      clock.advance({ minutes: 1 });
      await memory.costs.cancel(grace, project.id, cost.id, { reason: 'We can borrow one.' });

      expect(await shareOf(ada, cost)).toMatchObject({ status: 'paid' });
      expect(await shareOf(linus, cost)).toMatchObject({
        status: 'cancelled',
        cancelledAt: clock.now(),
      });
      await memory.costJobs.drain();
      expect(stripe.paymentCheckout(linusSession).status).toBe('expired');
      expect(
        await failure(async () =>
          memory.contributions.checkout(linus, (await shareOf(linus, cost)).id),
        ),
      ).toMatchObject({ code: 'contribution_closed' });
      expect(await memory.costs.get(ada, project.id, cost.id)).toMatchObject({
        contributions: [
          expect.objectContaining({ userId: ada.userId, status: 'paid' }),
          expect.objectContaining({ userId: linus.userId, status: 'cancelled', paidAt: null }),
        ],
      });
    });

    it('refunds a share paid as its cost ended, less the fee', async () => {
      const cost = await collecting();
      const sessionId = await open(linus, cost);
      await memory.members.leave(linus, project.id);
      // Linus pays before Troupe ends his Checkout.
      const paymentIntentId = stripe.payCheckout(sessionId);
      expect((await costNow(cost.id)).status).toBe('cancelled');
      expect((await shareOf(linus, cost)).status).toBe('cancelled');

      await memory.costJobs.drain();
      await memory.costJobs.drain();
      expect(stripe.calls).toContain(`refundPayment ${paymentIntentId}`);
      expect((await shareOf(linus, cost)).status).toBe('cancelled');
      expect(events('contribution.paid')).toEqual([]);
    });
  });

  describe('an account deleted (#58)', () => {
    it('cancels a cost not yet released, and gives back what was paid, keeping the books whole', async () => {
      await registerJobs(
        memory.costJobs,
        [refundContributionJob],
        stubJobServices({ costReleases: memory.costReleases }),
      );
      const cost = await collecting();
      const paid = await pay(ada, cost);

      await memory.account.delete(linus, { deleteMessages: false });
      // What the consumer of `user.deleted` does as the outbox delivers it.
      await memory.unitOfWork.run(() => memory.members.endForDeletedUser(linus.userId));

      // Money was in it, so it is refunded rather than simply cancelled.
      expect(await costNow(cost.id)).toMatchObject({
        status: 'refunding',
        lapseReason: 'member_left',
      });
      await memory.costJobs.drain();
      expect(stripe.calls).toContain(`refundPayment ${paid}`);
      expect((await costNow(cost.id)).status).toBe('refunded');
      const entries = await ledger();
      expect(entries.map(({ kind }) => kind)).toEqual(['cost_contribution', 'fee', 'refund']);
      // What came in went back, but for Stripe's fee: nothing is left over or missing.
      expect(entries.reduce((sum, { cents }) => sum + cents, 0)).toBe(0);
    });
  });

  describe('reminders', () => {
    async function reminded() {
      await memory.contributions.sweep();
      return events('contribution.reminded').map(({ audience }) => audience);
    }

    it("reminds each member of an unpaid share once a day in the project's time zone, until the deadline", async () => {
      const cost = await collecting();
      expect(await reminded()).toEqual([]);
      // Still the 10th in Toronto.
      clock.set('2026-12-11T04:59:00.000Z');
      expect(await reminded()).toEqual([]);

      clock.set('2026-12-11T05:00:00.000Z');
      const both = [
        { kind: 'users', userIds: [ada.userId] },
        { kind: 'users', userIds: [linus.userId] },
      ];
      expect(await reminded()).toEqual(both);
      clock.advance({ hours: 18 });
      expect(await reminded()).toEqual(both);
      expect((await shareOf(ada, cost)).remindedOn).toBe('2026-12-11');

      await pay(ada, cost);
      clock.set('2026-12-12T05:00:00.000Z');
      expect(await reminded()).toEqual([...both, { kind: 'users', userIds: [linus.userId] }]);

      clock.set(cost.deadline);
      expect(await reminded()).toHaveLength(3);
    });

    it('reminds them in the app and by email', async () => {
      const cost = await collecting();
      clock.set('2026-12-11T15:00:00.000Z');
      await memory.contributions.sweep();
      await memory.relayEvents();

      const page = await memory.notifications.list(linus, { limit: 100 });
      expect(
        page.items
          .filter(({ notification }) => notification.type === 'contribution_reminder')
          .map(({ notification }) => notification.data),
      ).toEqual([
        {
          costId: cost.id,
          contributionId: (await shareOf(linus, cost)).id,
          purpose: 'Studio rental',
          amountCents: 10_000,
          currency: 'usd',
          payBy: '2026-12-24',
        },
      ]);
      const mails = (await memory.mail.email.mailbox()).filter(
        ({ template }) => template === 'contribution-reminder',
      );
      expect(mails.map(({ to }) => to).sort()).toEqual([devEmail('ada'), devEmail('linus')]);
      expect(mails[0]?.subject).toBe('Your $100.00 share for Night Market is unpaid');
    });

    it("lets a member or their Claude Code remind whoever hasn't paid, once a day whoever reminds them (#45)", async () => {
      const cost = await collecting();
      // Not on the day Troupe asked them, and never the caller themself. Grace buys it: Troupe
      // collects no share from her.
      expect(await memory.costs.remind(ada, project.id, cost.id)).toEqual({
        reminded: [],
        skipped: [{ userId: linus.userId, reason: 'asked_today' }],
      });

      clock.set('2026-12-11T05:00:00.000Z');
      await pay(ada, cost);
      expect(await memory.costs.remind(agent(grace), project.id, cost.id)).toEqual({
        reminded: [linus.userId],
        skipped: [],
      });
      expect(events('contribution.reminded')).toEqual([
        {
          actorId: grace.userId,
          via: 'claude_code',
          audience: { kind: 'users', userIds: [linus.userId] },
          payload: {
            costId: cost.id,
            contributionId: (await shareOf(linus, cost)).id,
            userId: linus.userId,
            purpose: 'Studio rental',
            amountCents: 10_000,
            currency: 'usd',
            deadline: cost.deadline.toISOString(),
            payBy: '2026-12-24',
          },
        },
      ]);
      expect((await shareOf(linus, cost)).remindedOn).toBe('2026-12-11');
      // Once a day, whoever reminds him: Grace by hand, then Troupe's own reminders.
      expect(await memory.costs.remind(grace, project.id, cost.id)).toEqual({
        reminded: [],
        skipped: [{ userId: linus.userId, reason: 'reminded_today' }],
      });
      expect(await reminded()).toEqual([{ kind: 'users', userIds: [linus.userId] }]);

      clock.set(cost.deadline);
      expect(await memory.costs.remind(grace, project.id, cost.id)).toEqual({
        reminded: [],
        skipped: [{ userId: linus.userId, reason: 'deadline_passed' }],
      });
    });

    it('says who reminded them, and how, in the app and by email (#45)', async () => {
      const cost = await collecting();
      clock.set('2026-12-11T15:00:00.000Z');
      await memory.costs.remind(agent(grace), project.id, cost.id);
      clock.set('2026-12-12T15:00:00.000Z');
      await memory.contributions.sweep();
      await memory.relayEvents();

      const page = await memory.notifications.list(linus, { limit: 100 });
      expect(
        page.items
          .filter(({ notification }) => notification.type === 'contribution_reminder')
          .map(({ notification, actor }) => [notification.via, actor?.id ?? null]),
      ).toEqual([
        ['system', null],
        ['claude_code', grace.userId],
      ]);
      // Newest first: Troupe's own, which names nobody, then Grace's Claude Code's.
      const mails = (await memory.mail.email.mailbox()).filter(
        ({ template, to }) => template === 'contribution-reminder' && to === devEmail('linus'),
      );
      expect(mails.map(({ text }) => /^(.*)Your \$100\.00 share/.exec(text ?? '')?.[1])).toEqual([
        '',
        "grace's Claude Code sent you a reminder. ",
      ]);
      expect(mails[1]?.html).toContain('grace&#39;s Claude Code sent you a reminder.');
    });

    it('reminds only while a cost collects its shares, for those who work in the project (#45)', async () => {
      const { cost: open } = await memory.costs.propose(grace, project.id, {
        taskId: task.id,
        purpose: 'Lights',
        totalCents: 30_000,
        deadline: new Date(clock.now().getTime() + 14 * DAY),
        shares: thirds(),
      });
      const refused = await failure(() => memory.costs.remind(ada, project.id, open.id));
      expect(refused).toBeInstanceOf(InvalidState);
      expect(refused).toMatchObject({ code: 'cost_not_collecting', details: { status: 'open' } });
      expect(await failure(() => memory.costs.remind(ada, project.id, UNKNOWN))).toMatchObject({
        code: 'cost_not_found',
      });

      const cost = await collecting();
      const alan = await signIn('alan');
      await addMember(memory, project.id, alan.userId, 'joining');
      for (const someone of [alan, agent(alan)]) {
        expect(
          await failure(() => memory.costs.remind(someone, project.id, cost.id)),
        ).toMatchObject({ code: 'not_allowed' });
      }
      const margaret = await signIn('margaret');
      expect(await failure(() => memory.costs.remind(margaret, project.id, cost.id))).toMatchObject(
        { code: 'project_not_found' },
      );
      expect(events('contribution.reminded')).toEqual([]);
    });
  });

  describe('listing your shares', () => {
    it('lists your own, newest first, by status, a page at a time', async () => {
      const studio = await collecting();
      clock.advance({ hours: 1 });
      const lights = await collecting();
      await pay(ada, studio);

      const page = await memory.contributions.list(ada);
      expect(page.nextCursor).toBeNull();
      expect(
        page.items.map(({ contribution, cost, project: shown }) => [
          contribution.costId,
          contribution.status,
          cost.purpose,
          cost.status,
          shown.title,
        ]),
      ).toEqual([
        [lights.id, 'requested', 'Studio rental', 'funding', 'Night Market'],
        [studio.id, 'paid', 'Studio rental', 'funding', 'Night Market'],
      ]);
      const paid = await memory.contributions.list(ada, { status: 'paid' });
      expect(paid.items.map(({ contribution }) => contribution.costId)).toEqual([studio.id]);
      const first = await memory.contributions.list(ada, { limit: 1 });
      expect(first.items.map(({ contribution }) => contribution.costId)).toEqual([lights.id]);
      const next = await memory.contributions.list(ada, {
        limit: 1,
        cursor: first.nextCursor!,
      });
      expect(next.items.map(({ contribution }) => contribution.costId)).toEqual([studio.id]);
      expect((await memory.contributions.list(grace)).items).toEqual([]);
      expect(await failure(() => memory.contributions.list(agent(ada)))).toMatchObject({
        code: 'agent_not_allowed',
      });
    });
  });

  describe('guards', () => {
    it('ignores a payment that names no share, and never calls Stripe inside a unit', async () => {
      const cost = await collecting();
      const stray = await stripe.createPaymentCheckout({
        customerId: null,
        amountCents: 10_000,
        currency: 'usd',
        description: 'Share of Studio rental',
        successUrl: TEST_WEB_ORIGIN,
        cancelUrl: TEST_WEB_ORIGIN,
        expiresAt: new Date(clock.now().getTime() + DAY),
        metadata: { troupe_contribution_id: UNKNOWN, troupe_cost_id: cost.id },
        paymentMetadata: {},
        idempotencyKey: 'stray',
      });
      stripe.payCheckout(stray.id);
      await deliver(checkoutWebhook(stray.id));
      expect(events('contribution.paid')).toEqual([]);
      expect(await memory.costJobs.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });

      await expect(
        memory.unitOfWork.run(() => memory.contributions.syncCheckout(stray.id)),
      ).rejects.toThrow(
        'ContributionService.syncCheckout calls Stripe, so it runs outside a unit.',
      );
    });
  });

  describe('contributionEventHandlers', () => {
    it('takes completed and confirmed payment-mode Checkouts at the platform endpoint', () => {
      expect(
        contributionEventHandlers(memory.contributions).map(({ name, types }) => ({ name, types })),
      ).toEqual([
        {
          name: 'contributions.checkouts',
          types: ['checkout.session.completed', 'checkout.session.async_payment_succeeded'],
        },
      ]);
    });
  });
});
