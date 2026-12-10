import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '../domain/assets.js';
import type { Contribution } from '../domain/contributions.js';
import type { Cost, CostShareInput } from '../domain/costs.js';
import { Forbidden, InvalidState, NotFound, Validation } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
} from '../jobs/contributions.js';
import { costReleasesConsumer, refundContributionJob, releaseCostJob } from '../jobs/costs.js';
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
import { CostReleaseService, type CostReleaseServiceDeps } from './cost-releases.js';

/** An id nothing has. */
const UNKNOWN = '00000000-0000-7000-8000-000000000000';
const START = '2026-12-10T10:00:00.000Z';
const devEmail = (name: string) => `${name}@dev.troupe.localhost`;
/** What Troupe sends the buyer of each $100 share: what Stripe holds of it, less its fee. */
const NET = 10_000 - cardFee(10_000);

describe('CostReleaseService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project, and pays a share. */
  let ada: Actor;
  /** A member, who created the task and buys the studio. */
  let grace: Actor;
  /** A member, who pays a share. */
  let linus: Actor;
  /** In Toronto, five hours behind UTC in December. */
  let project: Project;
  /** Grace's task: booking the studio. */
  let task: Task;

  beforeEach(async () => {
    clock = new FixedClock(START);
    logger = new MemoryLogger();
    ids = new SequentialIds();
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
      [
        fundCostJob,
        settleContributionJob,
        expireContributionCheckoutJob,
        releaseCostJob,
        refundContributionJob,
      ],
      stubJobServices({ contributions: memory.contributions, costReleases: memory.costReleases }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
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
      deadline: new Date(clock.now().getTime() + 14 * 24 * 60 * 60_000),
      shares,
    });
    clock.advance({ seconds: 1 });
    await memory.costs.approve(ada, project.id, cost.id, { version: 1 });
    clock.advance({ seconds: 1 });
    return (await memory.costs.approve(linus, project.id, cost.id, { version: 1 })).cost;
  }

  /** The cost approved, and its shares asked for by its job. */
  async function collecting(): Promise<Cost> {
    const cost = await approve();
    await memory.costJobs.drain();
    return costNow(cost.id);
  }

  /** The studio, approved and paid for by Ada and Linus, then its jobs run. */
  async function paidFor(): Promise<Cost> {
    const cost = await collecting();
    await pay(ada, cost);
    clock.advance({ minutes: 1 });
    await pay(linus, cost);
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

  function outbox(type: string): OutboxEvent[] {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()].filter(
      (event) => event.type === type,
    );
  }

  function events(type: string) {
    return outbox(type).map(({ actorId, via, audience, payload }) => ({
      actorId,
      via,
      audience,
      payload,
    }));
  }

  function checkoutWebhook(sessionId: string): StoredStripeEvent {
    const type = 'checkout.session.completed';
    return {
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
  }

  /** The member pays their share on Stripe's page, and Stripe says so. Returns the payment. */
  async function pay(
    actor: Actor,
    cost: Pick<Cost, 'id'>,
    options: { readonly feeCents?: number | null } = {},
  ): Promise<string> {
    const share = await shareOf(actor, cost);
    await memory.contributions.checkout(actor, share.id);
    const sessionId = (await shareOf(actor, cost)).checkoutSessionId!;
    const paymentIntentId = stripe.payCheckout(sessionId, options);
    const event = checkoutWebhook(sessionId);
    for (const handler of contributionEventHandlers(memory.contributions)) {
      if (handler.types.includes(event.type)) await handler.handle(event);
    }
    return paymentIntentId;
  }

  async function chargeOf(paymentIntentId: string): Promise<string> {
    return (await stripe.retrievePayment(paymentIntentId))!.charge!.id;
  }

  /** The project's ledger, in order of kind, amount and member. */
  async function ledger() {
    const entries = await memory.ledgerRepository.list(project.id, {
      from: null,
      to: null,
      before: null,
      limit: 100,
    });
    return entries
      .map(({ kind, cents, currency, memberId }) => ({ kind, cents, currency, memberId }))
      .sort(
        (a, b) =>
          a.kind.localeCompare(b.kind) ||
          a.cents - b.cents ||
          (a.memberId ?? '').localeCompare(b.memberId ?? ''),
      );
  }

  function total(entries: readonly { readonly cents: number }[]): number {
    return entries.reduce((sum, { cents }) => sum + cents, 0);
  }

  /** The member finishes onboarding: their payout account can receive money. Returns it. */
  async function enable(actor: Actor): Promise<string> {
    const { account } = await memory.payoutAccounts.create(actor, { country: 'CA' });
    stripe.completeOnboarding(account.stripeAccountId);
    await memory.payoutAccounts.refresh(actor);
    return account.stripeAccountId;
  }

  function transfers() {
    return [...stripe.transfers.values()];
  }

  function calls(method: string): string[] {
    return stripe.calls.filter((call) => call.startsWith(`${method} `));
  }

  /** A receipt's file, uploaded to the project by `actor`. */
  async function uploaded(actor: Actor): Promise<Asset> {
    const bytes = new Uint8Array(64);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ticket = await memory.assets.requestUpload(actor, project.id, {
      filename: 'receipt.png',
      size: bytes.length,
    });
    await memory.storage.upload(ticket.upload, bytes);
    return memory.assets.complete(actor, project.id, ticket.asset.id);
  }

  /** The service with some of its parts changed. */
  function releasesWith(overrides: Partial<CostReleaseServiceDeps>): CostReleaseService {
    return new CostReleaseService({
      unitOfWork: memory.unitOfWork,
      costs: memory.costRepository,
      contributions: memory.contributionRepository,
      projects: memory.projectRepository,
      payoutAccounts: memory.payoutAccountRepository,
      ledger: memory.ledgerRepository,
      lapser: { lapseOne: () => Promise.reject(new Error('not expected')) },
      history: memory.costHistory,
      payments: stripe,
      jobs: memory.costJobs,
      ids,
      events: memory.events,
      clock,
      logger,
      ...overrides,
    });
  }

  describe('releasing the money', () => {
    it("sends the buyer what each member paid, less Stripe's fee, once everyone paid", async () => {
      const account = await enable(grace);
      const cost = await paidFor();
      const shares = [await shareOf(ada, cost), await shareOf(linus, cost)];

      expect(cost).toMatchObject({
        status: 'released',
        releasedAt: clock.now(),
        releaseHeldAt: null,
      });
      expect(transfers()).toEqual(
        shares.map(
          (share) =>
            expect.objectContaining({
              destination: account,
              amountCents: NET,
              currency: 'usd',
              sourceChargeId: share.chargeId,
              group: `cost_${cost.id}`,
              metadata: { troupe_contribution_id: share.id, troupe_cost_id: cost.id },
              idempotencyKey: `contribution:${share.id}:release`,
            }) as unknown,
        ),
      );
      const [first, second] = transfers();
      expect(shares).toEqual([
        expect.objectContaining({ status: 'paid', transferId: first!.id, releasedAt: clock.now() }),
        expect.objectContaining({
          status: 'paid',
          transferId: second!.id,
          releasedAt: clock.now(),
        }),
      ]);
      expect(events('cost.released')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: { costId: cost.id, version: 1, buyerId: grace.userId, shares: 2 },
        },
      ]);

      // What members paid came in and went out to Grace, less Stripe's fees: nothing is left.
      const entries = await ledger();
      expect(entries).toEqual([
        { kind: 'cost_contribution', cents: 10_000, currency: 'usd', memberId: ada.userId },
        { kind: 'cost_contribution', cents: 10_000, currency: 'usd', memberId: linus.userId },
        { kind: 'cost_release', cents: -NET, currency: 'usd', memberId: grace.userId },
        { kind: 'cost_release', cents: -NET, currency: 'usd', memberId: grace.userId },
        { kind: 'fee', cents: -cardFee(10_000), currency: 'usd', memberId: ada.userId },
        { kind: 'fee', cents: -cardFee(10_000), currency: 'usd', memberId: linus.userId },
      ]);
      expect(total(entries)).toBe(0);

      // Running it again sends nothing more.
      await memory.costReleases.release(project.id, cost.id);
      expect(calls('createTransfer')).toHaveLength(2);
      expect(await ledger()).toEqual(entries);
    });

    it('releases a cost its buyer pays alone at once, with nothing to send', async () => {
      const cost = await approve([
        { userId: ada.userId, amountCents: 0 },
        { userId: grace.userId, amountCents: 30_000 },
        { userId: linus.userId, amountCents: 0 },
      ]);
      await memory.costJobs.drain();
      expect(await costNow(cost.id)).toMatchObject({ status: 'released', releaseHeldAt: null });
      expect(stripe.calls).toEqual([]);
      expect(events('cost.release_held')).toEqual([]);
    });

    it("holds the money while the buyer's account can't receive it, tells them once, then sends it once it can", async () => {
      const cost = await paidFor();
      const heldAt = clock.now();
      expect(cost).toMatchObject({ status: 'funded', releaseHeldAt: heldAt });
      expect(transfers()).toEqual([]);
      expect(events('cost.release_held')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            version: 1,
            buyerId: grace.userId,
            purpose: 'Studio rental',
            amountCents: 20_000,
            currency: 'usd',
            // The deadline, two weeks after Grace proposed it, is later than a week after funding.
            holdUntil: '2026-12-24',
          },
        },
      ]);

      // The sweep looks again an hour later: still held, and nobody is told twice.
      clock.advance({ hours: 1 });
      expect(await memory.costReleases.sweep()).toEqual({
        lapsed: 0,
        reminded: 0,
        restarted: 1,
        failed: 0,
      });
      await memory.costJobs.drain();
      expect(await costNow(cost.id)).toMatchObject({ status: 'funded', releaseHeldAt: heldAt });
      expect(events('cost.release_held')).toHaveLength(1);

      // Grace finishes onboarding: her account's change sends what was held.
      clock.advance({ hours: 1 });
      await enable(grace);
      const [changed] = outbox('payout_account.updated').filter(
        ({ payload }) => payload.status === 'enabled',
      );
      const services = stubJobServices({ costReleases: memory.costReleases });
      await costReleasesConsumer.handle({ ...changed!, positions: [] }, services);
      await costReleasesConsumer.handle({ ...changed!, positions: [] }, services);
      await memory.costJobs.drain();
      expect(await costNow(cost.id)).toMatchObject({
        status: 'released',
        releaseHeldAt: heldAt,
        releasedAt: clock.now(),
      });
      expect(transfers().map(({ amountCents }) => amountCents)).toEqual([NET, NET]);
    });

    it('cancels the cost and gives everyone back what they paid once the hold runs out', async () => {
      const cost = await paidFor();
      const payments = [
        (await shareOf(ada, cost)).paymentIntentId,
        (await shareOf(linus, cost)).paymentIntentId,
      ];

      // A minute before the deadline, the money is still held.
      clock.advance({ days: 14, minutes: -4 });
      await memory.costReleases.sweep();
      await memory.costJobs.drain();
      expect((await costNow(cost.id)).status).toBe('funded');

      clock.advance({ hours: 1 });
      expect(await memory.costReleases.sweep()).toMatchObject({ restarted: 1 });
      await memory.costJobs.drain();

      expect(await costNow(cost.id)).toMatchObject({
        status: 'refunded',
        lapseReason: 'buyer_not_ready',
        decidedBy: null,
        refundedAt: clock.now(),
      });
      for (const member of [ada, linus]) {
        expect(await shareOf(member, cost)).toMatchObject({
          status: 'refunded',
          refundId: expect.stringMatching(/^re_/) as string,
          refundedAt: clock.now(),
          transferId: null,
        });
      }
      expect(calls('refundPayment')).toEqual(payments.map((id) => `refundPayment ${id!}`));
      expect(transfers()).toEqual([]);
      expect(events('cost.cancelled').map(({ payload }) => payload)).toEqual([
        { costId: cost.id, version: 1, lapseReason: 'buyer_not_ready', status: 'refunding' },
      ]);
      expect(events('contribution.refunded').map(({ payload }) => payload)).toEqual(
        [ada, linus].map(
          (member) =>
            expect.objectContaining({
              userId: member.userId,
              refundedCents: NET,
              currency: 'usd',
            }) as unknown,
        ),
      );
      expect(events('cost.refunded')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: { costId: cost.id, version: 1 },
        },
      ]);
      // Troupe pays none of Stripe's fees: what each member gets back is what they paid, less it.
      const entries = await ledger();
      expect(entries.filter(({ kind }) => kind === 'refund').map(({ cents }) => cents)).toEqual([
        -NET,
        -NET,
      ]);
      expect(total(entries)).toBe(0);

      // Nothing more happens after.
      clock.advance({ hours: 1 });
      expect(await memory.costReleases.sweep()).toEqual({
        lapsed: 0,
        reminded: 0,
        restarted: 0,
        failed: 0,
      });
    });

    it('sends no transfer twice, even once Stripe has forgotten its keys', async () => {
      await enable(grace);
      const cost = await paidFor();
      const share = await shareOf(ada, cost);
      const entries = await ledger();
      // Troupe stopped after Stripe made Ada's transfer, before recording it.
      await memory.unitOfWork.run(() =>
        memory.contributionRepository.update({ ...share, transferId: null, releasedAt: null }),
      );
      stripe.forgetKeys();

      clock.advance({ hours: 1 });
      expect(await memory.contributionRepository.awaitingRelease(10)).toEqual([
        expect.objectContaining({ id: share.id }),
      ]);
      expect(await memory.costReleases.sweep()).toMatchObject({ restarted: 1 });
      await memory.costJobs.drain();
      expect(calls('createTransfer')).toHaveLength(2);
      expect(await shareOf(ada, cost)).toMatchObject({
        transferId: share.transferId,
        releasedAt: clock.now(),
      });
      expect(await ledger()).toEqual(entries);
    });

    it('keeps sending what Stripe refused until it goes; by then, the cost can no longer be cancelled', async () => {
      const account = await enable(grace);
      // Stripe paused Grace's transfers, and Troupe hasn't heard yet.
      stripe.updateAccount(account, { transfers: 'inactive' });
      const cost = await paidFor();
      expect(cost.status).toBe('released');
      expect(transfers()).toEqual([]);
      expect(await memory.contributionRepository.awaitingRelease(10)).toHaveLength(2);

      expect(
        await failure(() =>
          memory.costs.cancel(grace, project.id, cost.id, { reason: 'Not needed.' }),
        ),
      ).toMatchObject({ code: 'cost_ended' });
      await memory.members.leave(linus, project.id);
      expect((await costNow(cost.id)).status).toBe('released');

      stripe.updateAccount(account, { transfers: 'active' });
      clock.advance({ minutes: 1 });
      await memory.costJobs.drain();
      expect(transfers().map(({ amountCents }) => amountCents)).toEqual([NET, NET]);
      expect(await memory.contributionRepository.awaitingRelease(10)).toEqual([]);
    });

    it('sends nothing of a payment disputed before its money went out', async () => {
      const account = await enable(grace);
      stripe.updateAccount(account, { transfers: 'inactive' });
      const cost = await paidFor();
      expect(cost.status).toBe('released');
      stripe.dispute(await chargeOf((await shareOf(ada, cost)).paymentIntentId!));

      stripe.updateAccount(account, { transfers: 'active' });
      clock.advance({ minutes: 1 });
      await memory.costJobs.drain();
      expect(await shareOf(ada, cost)).toMatchObject({
        status: 'paid',
        transferId: null,
        releasedAt: clock.now(),
      });
      expect(transfers().map(({ sourceChargeId }) => sourceChargeId)).toEqual([
        (await shareOf(linus, cost)).chargeId,
      ]);
      expect(await memory.contributionRepository.awaitingRelease(10)).toEqual([]);
    });

    it('waits for Stripe to settle every payment before releasing any of it', async () => {
      await enable(grace);
      const cost = await collecting();
      const unsettled = await pay(ada, cost, { feeCents: null });
      await pay(linus, cost);
      await memory.costJobs.drain();
      expect((await costNow(cost.id)).status).toBe('funded');
      expect(transfers()).toEqual([]);

      stripe.settle(await chargeOf(unsettled), cardFee(10_000));
      clock.advance({ minutes: 2 });
      await memory.costJobs.drain();
      expect((await costNow(cost.id)).status).toBe('released');
      expect(transfers()).toHaveLength(2);
    });
  });

  describe('refunds', () => {
    it('cancels a cost at its deadline before everyone paid, and refunds whoever paid, once', async () => {
      const cost = await collecting();
      const paid = await pay(ada, cost);
      await memory.costJobs.drain();
      clock.advance({ days: 14 });

      expect(await memory.costReleases.sweep()).toEqual({
        lapsed: 1,
        reminded: 0,
        restarted: 0,
        failed: 0,
      });
      await memory.costJobs.drain();
      expect(await costNow(cost.id)).toMatchObject({
        status: 'refunded',
        lapseReason: 'deadline_passed',
      });
      expect(await shareOf(ada, cost)).toMatchObject({ status: 'refunded' });
      expect(await shareOf(linus, cost)).toMatchObject({ status: 'cancelled' });
      expect(calls('refundPayment')).toEqual([`refundPayment ${paid}`]);

      // Another sweep, a job run again, Stripe forgetting its keys: nothing is refunded twice.
      clock.advance({ hours: 1 });
      stripe.forgetKeys();
      expect(await memory.costReleases.sweep()).toMatchObject({ lapsed: 0, restarted: 0 });
      await memory.costReleases.refund((await shareOf(ada, cost)).id);
      expect(calls('refundPayment')).toHaveLength(1);
      expect(events('contribution.refunded')).toHaveLength(1);
    });

    it('cancels costs nobody paid for at their deadline, with nothing to give back', async () => {
      const open = (
        await memory.costs.propose(grace, project.id, {
          taskId: task.id,
          purpose: 'Lights',
          totalCents: 20_000,
          deadline: new Date(clock.now().getTime() + 2 * 24 * 60 * 60_000),
          shares: [
            { userId: ada.userId, amountCents: 0 },
            { userId: grace.userId, amountCents: 10_000 },
            { userId: linus.userId, amountCents: 10_000 },
          ],
        })
      ).cost;
      const collected = await collecting();
      clock.advance({ days: 14 });
      expect(await memory.costReleases.sweep()).toMatchObject({ lapsed: 2, failed: 0 });
      for (const cost of [open, collected]) {
        expect(await costNow(cost.id)).toMatchObject({
          status: 'cancelled',
          lapseReason: 'deadline_passed',
          decidedBy: null,
        });
      }
      expect(stripe.calls.filter((call) => call.startsWith('refundPayment'))).toEqual([]);
    });

    it("refunds nothing of a disputed payment: the member's bank decides", async () => {
      const cost = await collecting();
      const paid = await pay(ada, cost);
      await memory.costJobs.drain();
      stripe.dispute(await chargeOf(paid));
      await memory.costs.cancel(grace, project.id, cost.id, { reason: 'We can borrow one.' });
      await memory.costJobs.drain();

      expect(calls('refundPayment')).toEqual([]);
      expect(await shareOf(ada, cost)).toMatchObject({ status: 'refunded', refundId: null });
      expect((await costNow(cost.id)).status).toBe('refunded');
      expect(events('contribution.refunded').map(({ payload }) => payload)).toEqual([
        expect.objectContaining({ userId: ada.userId, refundedCents: 0 }),
      ]);
    });

    it('waits for Stripe to settle a payment, and its refund, before recording it', async () => {
      const cost = await collecting();
      const unsettled = await pay(ada, cost, { feeCents: null });
      await memory.costs.cancel(grace, project.id, cost.id, { reason: 'We can borrow one.' });
      const share = await shareOf(ada, cost);
      expect(await failure(() => memory.costReleases.refund(share.id))).toMatchObject({
        message: expect.stringContaining("hasn't settled charge") as string,
      });

      // Stripe settles the payment, but a refund made on its dashboard isn't settled yet.
      const chargeId = await chargeOf(unsettled);
      stripe.settle(chargeId, cardFee(10_000));
      stripe.refund(chargeId, 1_000, { moved: false });
      expect(await failure(() => memory.costReleases.refund(share.id))).toMatchObject({
        message: expect.stringContaining("hasn't settled the refund") as string,
      });
      expect((await shareOf(ada, cost)).status).toBe('paid');
      expect((await costNow(cost.id)).status).toBe('refunding');

      // Until the share is refunded, the sweep starts its refund again, once an hour.
      clock.advance({ hours: 1 });
      expect(await memory.costReleases.sweep()).toMatchObject({ restarted: 1 });
      expect(await memory.costReleases.sweep()).toMatchObject({ restarted: 0 });
    });
  });

  describe('notifications', () => {
    it('tells only the buyer, in the app and by email, that the money is held for them', async () => {
      const cost = await paidFor();
      await memory.relayEvents();

      const page = await memory.notifications.list(grace, { limit: 100 });
      expect(
        page.items
          .filter(({ notification }) => notification.type === 'cost_release_held')
          .map(({ notification: { data }, actor }) => ({ data, actor })),
      ).toEqual([
        {
          data: {
            costId: cost.id,
            purpose: 'Studio rental',
            amountCents: 20_000,
            currency: 'usd',
            holdUntil: '2026-12-24',
          },
          actor: null,
        },
      ]);
      for (const member of [ada, linus]) {
        const theirs = await memory.notifications.list(member, { limit: 100 });
        expect(theirs.items.map(({ notification }) => notification.type)).not.toContain(
          'cost_release_held',
        );
      }
      const mails = (await memory.mail.email.mailbox()).filter(
        ({ template }) => template === 'cost-release-held',
      );
      expect(mails.map(({ to }) => to)).toEqual([devEmail('grace')]);
      expect(mails[0]?.subject).toBe('Members paid $200.00 for Studio rental: set up payouts');
      expect(mails[0]?.text).toContain(`${TEST_WEB_ORIGIN}/settings/payouts`);
      expect(mails[0]?.text).toContain('Unless it can by 2026-12-24');
    });

    it('tells everyone who works in the project that a receipt is overdue, the buyer as you', async () => {
      await enable(grace);
      const cost = await paidFor();
      clock.advance({ days: 14 });
      await memory.costReleases.sweep();
      await memory.relayEvents();

      for (const member of [ada, grace, linus]) {
        const page = await memory.notifications.list(member, { limit: 100 });
        expect(
          page.items
            .filter(({ notification }) => notification.type === 'cost_receipt_overdue')
            .map(({ notification: { data }, actor }) => ({ data, actor })),
        ).toEqual([
          {
            data: { costId: cost.id, purpose: 'Studio rental', buyerId: grace.userId },
            actor: null,
          },
        ]);
      }
      const mails = (await memory.mail.email.mailbox()).filter(
        ({ template }) => template === 'cost-receipt-overdue',
      );
      expect(mails.map(({ to }) => to).sort()).toEqual(
        ['ada', 'grace', 'linus'].map((name) => devEmail(name)),
      );
      const to = (name: string) => mails.find((mail) => mail.to === devEmail(name))?.text ?? '';
      expect(to('grace')).toContain(
        'You received the money members paid for a cost on "Night Market"',
      );
      for (const name of ['ada', 'linus']) {
        expect(to(name)).toMatch(
          /^\S.* received the money members paid .* hasn't shown what was spent yet/,
        );
        expect(to(name)).not.toContain('You received');
      }
    });
  });

  describe('receipts', () => {
    it('reminds everyone once that the buyer has not shown what they spent two weeks on', async () => {
      await enable(grace);
      const cost = await paidFor();
      clock.advance({ days: 14 });
      expect(await memory.costReleases.sweep()).toEqual({
        lapsed: 0,
        reminded: 1,
        restarted: 0,
        failed: 0,
      });
      expect(events('cost.receipt_overdue')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            version: 1,
            purpose: 'Studio rental',
            buyerId: grace.userId,
          },
        },
      ]);
      expect(await costNow(cost.id)).toMatchObject({ receiptRemindedAt: clock.now() });
      clock.advance({ hours: 1 });
      expect((await memory.costReleases.sweep()).reminded).toBe(0);
    });

    it('lets the buyer show what they spent, with its file, once the money is released', async () => {
      await enable(grace);
      const cost = await paidFor();
      const file = await uploaded(grace);
      clock.advance({ hours: 1 });

      const done = await memory.costs.receipt(grace, project.id, cost.id, {
        assetId: file.id,
        spentCents: 29_500,
        note: ' Paid at the door. ',
      });
      expect(done.cost).toMatchObject({
        status: 'completed',
        receipt: {
          assetId: file.id,
          spentCents: 29_500,
          note: 'Paid at the door.',
          at: clock.now(),
        },
      });
      expect(events('cost.completed')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            version: 1,
            spentCents: 29_500,
            currency: 'usd',
            assetId: file.id,
          },
        },
      ]);
      // Members aren't reminded of a receipt shown.
      clock.advance({ days: 14 });
      expect((await memory.costReleases.sweep()).reminded).toBe(0);
      expect(
        await failure(() =>
          memory.costs.receipt(grace, project.id, cost.id, { assetId: file.id, spentCents: 1 }),
        ),
      ).toMatchObject({ code: 'cost_not_released', message: 'This cost has its receipt already.' });
    });

    it('is for the buyer alone, in the web app, with a file of the project once released', async () => {
      const unreleased = await collecting();
      expect(
        await failure(() =>
          memory.costs.receipt(grace, project.id, unreleased.id, { assetId: null, spentCents: 0 }),
        ),
      ).toBeInstanceOf(InvalidState);
      await memory.costs.cancel(grace, project.id, unreleased.id, { reason: 'Changed plans.' });

      await enable(grace);
      const cost = await paidFor();
      const file = await uploaded(grace);
      const receipt = { assetId: file.id, spentCents: 29_500 };
      expect(
        await failure(() => memory.costs.receipt(ada, project.id, cost.id, receipt)),
      ).toBeInstanceOf(Forbidden);
      const agent = { userId: grace.userId, via: 'claude_code', projectId: project.id } as const;
      expect(
        await failure(() => memory.costs.receipt(agent, project.id, cost.id, receipt)),
      ).toBeInstanceOf(Forbidden);
      expect(
        await failure(() =>
          memory.costs.receipt(grace, project.id, cost.id, { ...receipt, assetId: UNKNOWN }),
        ),
      ).toMatchObject({ code: 'asset_not_found' });
      const pending = await memory.assets.requestUpload(grace, project.id, {
        filename: 'later.png',
        size: 64,
      });
      expect(
        await failure(() =>
          memory.costs.receipt(grace, project.id, cost.id, {
            ...receipt,
            assetId: pending.asset.id,
          }),
        ),
      ).toBeInstanceOf(NotFound);
      expect(
        await failure(() =>
          memory.costs.receipt(grace, project.id, cost.id, { assetId: null, spentCents: 29_500 }),
        ),
      ).toBeInstanceOf(Validation);
      expect(
        await failure(() => memory.costs.receipt(grace, project.id, UNKNOWN, receipt)),
      ).toMatchObject({ code: 'cost_not_found' });
      expect((await costNow(cost.id)).status).toBe('released');
    });
  });

  describe('history', () => {
    it('shows every change to a cost, by whom or by which rule, oldest first', async () => {
      await enable(grace);
      const cost = await paidFor();
      const file = await uploaded(grace);
      await memory.costs.receipt(grace, project.id, cost.id, { assetId: file.id, spentCents: 0 });

      const changes = await memory.costs.history(linus, project.id, cost.id);
      expect(
        changes.map(({ from, to, by, rule, details }) => ({
          from,
          to,
          by: by === null ? null : `${by.userId === grace.userId ? 'grace' : 'linus'} ${by.via}`,
          rule,
          details,
        })),
      ).toEqual([
        { from: null, to: 'open', by: 'grace web', rule: null, details: { totalCents: 30_000 } },
        { from: 'open', to: 'approved', by: 'linus web', rule: null, details: {} },
        { from: 'approved', to: 'funding', by: null, rule: 'shares_asked', details: { shares: 2 } },
        { from: 'funding', to: 'funded', by: null, rule: 'all_paid', details: {} },
        { from: 'funded', to: 'released', by: null, rule: 'released', details: { shares: 2 } },
        {
          from: 'released',
          to: 'completed',
          by: 'grace web',
          rule: null,
          details: { spentCents: 0, withFile: true },
        },
      ]);
      expect(changes.every(({ costId, version }) => costId === cost.id && version === 1)).toBe(
        true,
      );
      expect(await failure(() => memory.costs.history(linus, project.id, UNKNOWN))).toMatchObject({
        code: 'cost_not_found',
      });
    });
  });

  describe('guards', () => {
    it('never calls Stripe inside a unit, and moves no money while payments are off', async () => {
      await expect(
        memory.unitOfWork.run(() => memory.costReleases.release(project.id, UNKNOWN)),
      ).rejects.toThrow(/runs outside a unit/);
      await expect(
        memory.unitOfWork.run(() => memory.costReleases.refund(UNKNOWN)),
      ).rejects.toThrow(/runs outside a unit/);

      const cost = await collecting();
      await pay(ada, cost);
      await memory.costJobs.drain();
      await memory.costs.cancel(grace, project.id, cost.id, { reason: 'Changed plans.' });
      const off = releasesWith({ payments: null });
      await expect(off.refund((await shareOf(ada, cost)).id)).rejects.toThrow(/Payments are off/);
    });

    it('leaves alone what is not its to move', async () => {
      const cost = await collecting();
      await pay(ada, cost);
      await memory.costJobs.drain();
      // A cost or share that isn't there, a share not paid, a cost still collecting.
      await memory.costReleases.release(project.id, UNKNOWN);
      await memory.costReleases.refund(UNKNOWN);
      await memory.costReleases.refund((await shareOf(linus, cost)).id);
      await memory.costReleases.refund((await shareOf(ada, cost)).id);
      await memory.costReleases.release(project.id, cost.id);
      expect(calls('refundPayment')).toEqual([]);
      expect(calls('createTransfer')).toEqual([]);
      expect(await memory.costReleases.queueReleases(linus.userId, 'evt_1')).toBe(0);
    });

    it('logs a cost the sweep fails on, and goes on with the rest', async () => {
      const cost = await collecting();
      clock.advance({ days: 14 });
      const failing = releasesWith({
        lapser: { lapseOne: () => Promise.reject(new Error('The database is down.')) },
      });
      expect(await failing.sweep()).toEqual({ lapsed: 0, reminded: 0, restarted: 0, failed: 1 });
      expect(logger.find('cost not cancelled at its deadline')).toMatchObject({
        level: 'warn',
        fields: { costId: cost.id, err: 'The database is down.' },
      });
      expect((await costNow(cost.id)).status).toBe('funding');
    });
  });
});
