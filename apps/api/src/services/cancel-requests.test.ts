import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Pledge } from '../domain/campaigns.js';
import { Conflict, Forbidden, InvalidState, NotFound, Validation } from '../domain/errors.js';
import type { Membership, Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { chargePledgeJob, refundPledgeJob } from '../jobs/collection.js';
import { registerJobs } from '../jobs/definition.js';
import { releasePledgeCardJob } from '../jobs/pledges.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import {
  campaignInput,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
  RELEASE_DATE,
} from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { cardFee, FakePayments, paymentEvent } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { collectionEventHandlers } from './collection.js';

/** An id no request has. */
const UNKNOWN = '00000000-0000-7000-8000-000000000000';

describe('CancelRequestService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  let graceMembership: Membership;
  /** Joins later, in some tests. */
  let alan: Actor;
  /** Joins later as a member, in some tests. */
  let linus: Actor;
  let project: Project;
  let pageToken: string;
  /** $50 to reach by its deadline, 30 days away. */
  let campaign: Campaign;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace, alan, linus] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
    ];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      timezone: 'UTC',
    }));
    graceMembership = await addMember(memory, project.id, grace.userId);
    pageToken = await readyToBack(memory, project, ada, grace);
    ({ campaign } = await launchCampaign(
      memory,
      ada,
      project.id,
      campaignInput(clock.now(), { goalCents: 5_000 }),
    ));
    await registerJobs(
      memory.pledgeJobs,
      [releasePledgeCardJob, chargePledgeJob, refundPledgeJob],
      stubJobServices({ pledges: memory.pledges, collection: memory.collection }),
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

  /** The error `work` fails with. */
  async function failure(work: () => Promise<unknown>): Promise<unknown> {
    try {
      await work();
    } catch (error) {
      return error;
    }
    throw new Error('It did not fail.');
  }

  /** A backer pledges `amountCents` without a reward, and saves a card. */
  async function back(name: string, amountCents: number) {
    const email = `${name}@example.com`;
    const saved = await pledgeWithCard(memory, stripe, pageToken, { email, amountCents });
    return { ...saved, email, card: (await pledgeOf(saved.pledgeId)).paymentMethodId! };
  }

  /**
   * Ann pledges $30 and Bo $20, the deadline comes, both cards are charged, and the ledger
   * records both payments: the campaign is funded.
   */
  async function fund() {
    const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
    await closeAndCharge();
    for (const { pledgeId } of [ann, bo]) {
      await memory.ledger.recordPayment((await pledgeOf(pledgeId)).paymentIntentId!);
    }
    expect((await campaignNow()).status).toBe('funded');
    return [ann, bo] as const;
  }

  /** The deadline comes, the sweep closes the campaign, and the charges it queued run. */
  async function closeAndCharge(): Promise<void> {
    clock.set(campaign.deadline);
    await memory.collection.sweep();
    await memory.pledgeJobs.drain();
  }

  /** Ada asks to cancel, and Grace approves: the project is cancelled. */
  async function cancelByHand(): Promise<string> {
    const { request } = await memory.cancelRequests.request(ada, project.id, {
      reason: 'Our lead left the film.',
    });
    await memory.cancelRequests.approve(grace, project.id, { requestId: request.id });
    return request.id;
  }

  /**
   * Ada proposes the agreement again, as it is but for `changes`, and everyone it names accepts.
   * Naming someone still joining makes them a member.
   */
  async function amend(changes: { releaseDate?: string; naming?: Actor }): Promise<void> {
    const current = (await memory.agreementRepository.current(project.id))!;
    const named = [grace, ...(changes.naming === undefined ? [] : [changes.naming])];
    const share = Math.floor(10_000 / (named.length + 1));
    const proposal = await memory.terms.propose(ada, project.id, {
      basedOnVersion: current.proposalVersion,
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 10_000 - share * named.length },
        ...named.map(({ userId }) => ({ userId, bps: share })),
      ],
      sources: current.sources.map(({ key, label, kind }) => ({ key, label, kind })),
      releaseDate: changes.releaseDate ?? current.releaseDate,
    });
    for (const member of named) await memory.terms.accept(member, project.id, proposal.version);
  }

  /** Troupe paid Grace out of what backers paid (#40), as the ledger shows it. */
  async function payOut(): Promise<void> {
    const at = clock.now();
    await memory.unitOfWork.run(() =>
      memory.ledgerRepository.append([
        {
          id: memory.ids.next(),
          projectId: project.id,
          kind: 'transfer',
          cents: -1_000,
          currency: 'usd',
          incomeId: null,
          memberId: graceMembership.id,
          balanceTransactionId: null,
          occurredAt: at,
          recordedAt: at,
        },
      ]),
    );
  }

  async function pledgeOf(pledgeId: string): Promise<Pledge> {
    const pledge = await memory.pledgeRepository.get(pledgeId);
    if (pledge === null) throw new Error(`No pledge ${pledgeId}.`);
    return pledge;
  }

  async function campaignNow(): Promise<Campaign> {
    return (await memory.campaignRepository.get(campaign.id))!;
  }

  async function projectNow(): Promise<Project> {
    return (await memory.projectRepository.get(project.id))!;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  /** The emails sent to `email` after pledging, newest first. */
  async function mailTo(email: string) {
    return (await memory.mail.email.mailbox()).filter(
      ({ to, template }) => to === email && template !== 'pledge',
    );
  }

  /** The income recorded for a pledge's payment, as Stripe's webhook about its charge left it. */
  async function incomeOf(pledgeId: string) {
    const { paymentIntentId } = await pledgeOf(pledgeId);
    const income = await memory.incomeRepository.byPaymentIntent(paymentIntentId!);
    await memory.ledger.syncCharge(income!.chargeId);
    return memory.incomeRepository.byPaymentIntent(paymentIntentId!);
  }

  async function deliver(type: string, paymentIntentId: string): Promise<void> {
    const event: StoredStripeEvent = {
      id: `evt_test_${type}`,
      endpoint: 'platform',
      type,
      account: null,
      payload: {
        ...paymentEvent({ type }).payload,
        data: { object: { id: paymentIntentId, object: 'payment_intent' } },
      },
      createdAt: clock.now(),
      receivedAt: clock.now(),
      status: 'pending',
      attempts: 0,
      lastError: null,
      processedAt: null,
    };
    for (const handler of collectionEventHandlers(memory.collection)) {
      if (handler.types.includes(type)) await handler.handle(event);
    }
  }

  describe('cancelling by hand', () => {
    it('cancels the project once everyone who works in it approved, and nobody still joining', async () => {
      await fund();
      await addMember(memory, project.id, alan.userId, 'joining');
      clock.advance({ days: 1 });
      const askedAt = clock.now();

      const asked = await memory.cancelRequests.request(ada, project.id, {
        reason: '  Our lead left the film.  ',
      });
      expect(asked).toEqual({
        request: expect.objectContaining({
          projectId: project.id,
          requestedBy: ada.userId,
          reason: 'Our lead left the film.',
          status: 'open',
          approvals: [{ userId: ada.userId, at: askedAt }],
          decidedBy: null,
          decidedAt: null,
          lapseReason: null,
          version: 1,
        }) as unknown,
        awaiting: [grace.userId],
      });
      expect(await memory.cancelRequests.get(grace, project.id)).toEqual(asked);
      expect(events('project.cancel_requested')).toEqual([
        {
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { requestId: asked.request.id },
        },
      ]);
      expect((await projectNow()).status).toBe('active');

      clock.advance({ hours: 2 });
      const approved = await memory.cancelRequests.approve(grace, project.id, {
        requestId: asked.request.id,
      });
      expect(approved).toEqual({
        request: expect.objectContaining({
          status: 'approved',
          approvals: [
            { userId: ada.userId, at: askedAt },
            { userId: grace.userId, at: clock.now() },
          ],
          decidedBy: grace.userId,
          decidedAt: clock.now(),
          version: 3,
        }) as unknown,
        awaiting: [],
      });
      expect(await memory.cancelRequests.get(ada, project.id)).toEqual(approved);
      expect(await projectNow()).toMatchObject({
        status: 'cancelled',
        cancelledAt: clock.now(),
        completedAt: null,
        pageStatus: 'closed',
      });
      expect(await campaignNow()).toMatchObject({
        status: 'cancelled',
        endedBy: grace.userId,
        endedAt: clock.now(),
        settledAt: null,
      });
      expect(events('project.cancel_approved')).toHaveLength(1);
      expect(events('project.cancelled')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'everyone' },
          payload: {
            campaignId: campaign.id,
            requestId: asked.request.id,
            by: 'members',
            shipBy: null,
          },
        },
      ]);
      expect(events('project.page_closed')).toHaveLength(1);
    });

    it('refunds every backer what they paid, less the fee Stripe kept, once, however often it runs', async () => {
      const [ann, bo] = await fund();
      await cancelByHand();
      const cancelledAt = clock.now();
      await memory.mail.email.clearMailbox();

      // Stripe is down for the first refunds: the ledger shows them owed meanwhile.
      stripe.failing = new Error('Stripe is down');
      expect(await memory.collection.sweep()).toMatchObject({ settled: 1, failed: 0 });
      expect(await campaignNow()).toMatchObject({ status: 'cancelled', settledAt: cancelledAt });
      expect(await memory.pledgeJobs.drain()).toMatchObject({ completed: 0, retried: 2 });
      const owed = 3_000 - cardFee(3_000) + (2_000 - cardFee(2_000));
      expect((await memory.ledger.listLedger(ada, project.id)).refundsOwed).toEqual([
        { currency: 'usd', cents: owed, backers: 2 },
      ]);

      stripe.failing = null;
      clock.advance({ minutes: 1 });
      expect(await memory.pledgeJobs.drain()).toMatchObject({ completed: 2, failed: 0 });
      expect((await memory.ledger.listLedger(ada, project.id)).refundsOwed).toEqual([]);

      // Every way it could run again refunds nothing more.
      await memory.collection.refund(ann.pledgeId);
      clock.advance({ hours: 2 });
      await memory.collection.sweep();
      await memory.pledgeJobs.drain();
      for (const [backer, paid] of [
        [ann, 3_000],
        [bo, 2_000],
      ] as const) {
        const refund = paid - cardFee(paid);
        expect(await pledgeOf(backer.pledgeId)).toMatchObject({
          status: 'refunded',
          refundedCents: refund,
        });
        expect(await incomeOf(backer.pledgeId)).toMatchObject({ refundedCents: refund });
        const [mail, ...more] = await mailTo(backer.email);
        expect(more).toEqual([]);
        expect(mail).toMatchObject({ template: 'pledge-refunded' });
        expect(mail?.text).toContain('The team cancelled "Night Market", so your pledge of');
      }
      expect(events('pledge.refunded')).toMatchObject([
        { payload: { pledgeId: ann.pledgeId, reason: 'cancelled' } },
        { payload: { pledgeId: bo.pledgeId, reason: 'cancelled' } },
      ]);
    });

    it("cancels a payment Stripe didn't confirm, and refunds one its bank confirmed after", async () => {
      const [ann, bo, cy] = [
        await back('ann', 1_000),
        await back('bo', 2_000),
        await back('cy', 3_000),
      ];
      stripe.unconfirmable.add(ann.card);
      stripe.cardOutcomes.set(bo.card, { status: 'processing' });
      await closeAndCharge();
      const [annPayment, boPayment] = [
        (await pledgeOf(ann.pledgeId)).paymentIntentId!,
        (await pledgeOf(bo.pledgeId)).paymentIntentId!,
      ];
      expect((await pledgeOf(ann.pledgeId)).status).toBe('charging');
      expect((await pledgeOf(bo.pledgeId)).status).toBe('charging');
      expect((await campaignNow()).status).toBe('collecting');
      await memory.ledger.recordPayment((await pledgeOf(cy.pledgeId)).paymentIntentId!);

      await cancelByHand();
      // Ann's payment is cancelled in Stripe; Bo's waits on the bank, so the campaign isn't
      // settled yet.
      expect(await memory.collection.sweep()).toMatchObject({ settled: 0, failed: 1 });
      expect(stripe.offSessionPayments.get(annPayment)?.status).toBe('canceled');
      expect(await pledgeOf(ann.pledgeId)).toMatchObject({
        status: 'released',
        paymentIntentId: annPayment,
        paidAt: null,
      });
      // Ann's charge job, run again, leaves her released pledge alone.
      stripe.unconfirmable.clear();
      clock.advance({ minutes: 2 });
      await memory.pledgeJobs.drain();
      expect((await pledgeOf(ann.pledgeId)).status).toBe('released');

      stripe.finishPayment(boPayment, { status: 'succeeded' });
      await deliver('payment_intent.succeeded', boPayment);
      expect((await pledgeOf(bo.pledgeId)).status).toBe('paid');
      await memory.ledger.recordPayment(boPayment);
      clock.advance({ minutes: 5 });
      expect(await memory.collection.sweep()).toMatchObject({ settled: 1, failed: 0 });
      await memory.pledgeJobs.drain();

      for (const [backer, paid] of [
        [bo, 2_000],
        [cy, 3_000],
      ] as const) {
        expect(await pledgeOf(backer.pledgeId)).toMatchObject({
          status: 'refunded',
          refundedCents: paid - cardFee(paid),
        });
      }
      const [annMail] = await mailTo(ann.email);
      expect(annMail).toMatchObject({ template: 'pledge-ended' });
      expect(annMail?.text).toContain('was not charged');
    });

    it('ends the request with one decline, even from someone who approved it', async () => {
      await fund();
      await addMember(memory, project.id, linus.userId);
      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });
      const decision = { requestId: request.id };
      const once = await memory.cancelRequests.approve(grace, project.id, decision);
      expect(once.awaiting).toEqual([linus.userId]);
      // Approving again changes nothing.
      expect(await memory.cancelRequests.approve(grace, project.id, decision)).toEqual(once);
      expect(events('project.cancel_approved')).toHaveLength(1);

      const declined = await memory.cancelRequests.decline(grace, project.id, decision);
      expect(declined).toEqual({
        request: expect.objectContaining({
          status: 'declined',
          decidedBy: grace.userId,
          decidedAt: clock.now(),
        }) as unknown,
        awaiting: [],
      });
      expect(events('project.cancel_declined')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { requestId: request.id },
        },
      ]);
      expect((await projectNow()).status).toBe('active');
      expect((await campaignNow()).status).toBe('funded');
      for (const decide of [
        () => memory.cancelRequests.approve(linus, project.id, decision),
        () => memory.cancelRequests.decline(linus, project.id, decision),
        () => memory.cancelRequests.withdraw(ada, project.id, decision),
      ]) {
        const closed = await failure(decide);
        expect(closed).toBeInstanceOf(InvalidState);
        expect(closed).toMatchObject({ code: 'cancel_request_closed' });
      }

      // Asking again starts over.
      const again = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We really stopped.',
      });
      expect(again.request).toMatchObject({
        status: 'open',
        approvals: [{ userId: ada.userId, at: clock.now() }],
      });
      expect((await memory.cancelRequests.get(linus, project.id)).request.id).toBe(
        again.request.id,
      );
    });

    it('lets only whoever asked withdraw the request, and not decline it', async () => {
      await fund();
      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });
      const decision = { requestId: request.id };

      const own = await failure(() => memory.cancelRequests.decline(ada, project.id, decision));
      expect(own).toBeInstanceOf(Conflict);
      expect(own).toMatchObject({ code: 'own_request' });
      const notTheirs = await failure(() =>
        memory.cancelRequests.withdraw(grace, project.id, decision),
      );
      expect(notTheirs).toBeInstanceOf(Forbidden);
      expect(notTheirs).toMatchObject({ code: 'not_allowed' });

      const withdrawn = await memory.cancelRequests.withdraw(ada, project.id, decision);
      expect(withdrawn.request).toMatchObject({
        status: 'withdrawn',
        decidedBy: ada.userId,
        decidedAt: clock.now(),
      });
      expect(events('project.cancel_withdrawn')).toHaveLength(1);
      expect(
        await failure(() => memory.cancelRequests.withdraw(ada, project.id, decision)),
      ).toMatchObject({ code: 'cancel_request_closed' });
      expect((await projectNow()).status).toBe('active');
    });

    it('takes one request at a time, from an owner, with a reason', async () => {
      await fund();
      await addMember(memory, project.id, alan.userId, 'joining');
      const missing = await failure(() => memory.cancelRequests.get(ada, project.id));
      expect(missing).toBeInstanceOf(NotFound);
      expect(missing).toMatchObject({ code: 'cancel_request_not_found' });
      expect(
        await failure(() =>
          memory.cancelRequests.request(grace, project.id, { reason: 'We stopped.' }),
        ),
      ).toMatchObject({ code: 'not_allowed' });
      const empty = await failure(() =>
        memory.cancelRequests.request(ada, project.id, { reason: ' \n ' }),
      );
      expect(empty).toBeInstanceOf(Validation);
      expect(empty).toMatchObject({
        code: 'cancel_request_invalid',
        fieldErrors: [expect.objectContaining({ path: 'reason', code: 'reason_empty' })],
      });
      expect(
        await failure(() =>
          memory.cancelRequests.request(ada, project.id, { reason: 'x'.repeat(2_001) }),
        ),
      ).toMatchObject({ fieldErrors: [expect.objectContaining({ code: 'reason_too_long' })] });

      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'x'.repeat(2_000),
      });
      const again = await failure(() =>
        memory.cancelRequests.request(ada, project.id, { reason: 'Again.' }),
      );
      expect(again).toBeInstanceOf(Conflict);
      expect(again).toMatchObject({ code: 'cancel_request_open' });
      expect(
        await failure(() =>
          memory.cancelRequests.approve(grace, project.id, { requestId: UNKNOWN }),
        ),
      ).toMatchObject({ code: 'cancel_request_not_found' });
      // Someone still joining doesn't see it, nor decide on it.
      for (const work of [
        () => memory.cancelRequests.get(alan, project.id),
        () => memory.cancelRequests.approve(alan, project.id, { requestId: request.id }),
      ]) {
        expect(await failure(work)).toMatchObject({ code: 'not_allowed' });
      }
    });

    it('cancels only a project whose campaign collected, and never one that paid anyone out', async () => {
      // While the campaign is live, its owners cancel it instead.
      const live = await failure(() =>
        memory.cancelRequests.request(ada, project.id, { reason: 'We stopped.' }),
      );
      expect(live).toBeInstanceOf(InvalidState);
      expect(live).toMatchObject({ code: 'campaign_not_collected' });

      await fund();
      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });
      await payOut();
      const paid = await failure(() =>
        memory.cancelRequests.approve(grace, project.id, { requestId: request.id }),
      );
      expect(paid).toBeInstanceOf(Conflict);
      expect(paid).toMatchObject({ code: 'paid_out' });
      // Nothing changed, the approval included.
      expect((await memory.cancelRequests.get(ada, project.id)).request).toMatchObject({
        status: 'open',
        approvals: [{ userId: ada.userId }],
      });
      expect(events('project.cancel_approved')).toEqual([]);

      await memory.cancelRequests.withdraw(ada, project.id, { requestId: request.id });
      expect(
        await failure(() =>
          memory.cancelRequests.request(ada, project.id, { reason: 'We stopped.' }),
        ),
      ).toMatchObject({ code: 'paid_out' });
      expect((await projectNow()).status).toBe('active');
    });

    it("is by hand only: Claude Code can't read, ask, approve, decline or withdraw", async () => {
      await fund();
      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });
      const decision = { requestId: request.id };
      for (const work of [
        () => memory.cancelRequests.get(agent(ada), project.id),
        () => memory.cancelRequests.request(agent(ada), project.id, { reason: 'Stop.' }),
        () => memory.cancelRequests.approve(agent(grace), project.id, decision),
        () => memory.cancelRequests.decline(agent(grace), project.id, decision),
        () => memory.cancelRequests.withdraw(agent(ada), project.id, decision),
      ]) {
        const refused = await failure(work);
        expect(refused).toBeInstanceOf(Forbidden);
        expect(refused).toMatchObject({ code: 'agent_not_allowed' });
      }
      expect((await memory.cancelRequests.get(ada, project.id)).request.status).toBe('open');
    });
  });

  describe('a request asks the team as it is', () => {
    it('lapses when someone joins the work through new terms', async () => {
      await fund();
      await addMember(memory, project.id, alan.userId, 'joining');
      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });

      await amend({ naming: alan });
      expect((await memory.cancelRequests.get(ada, project.id)).request).toMatchObject({
        status: 'lapsed',
        lapseReason: 'member_joined',
        decidedBy: null,
        decidedAt: clock.now(),
      });
      expect(events('project.cancel_lapsed')).toMatchObject([
        {
          audience: { kind: 'members' },
          payload: { requestId: request.id, reason: 'member_joined' },
        },
      ]);
      expect(
        await failure(() =>
          memory.cancelRequests.approve(grace, project.id, { requestId: request.id }),
        ),
      ).toMatchObject({ code: 'cancel_request_closed' });
    });

    it('lapses when someone who works in it leaves, or it is completed, but not for someone joining', async () => {
      await fund();
      await addMember(memory, project.id, alan.userId, 'joining');
      await addMember(memory, project.id, linus.userId);
      const first = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });

      await memory.members.leave(alan, project.id);
      expect((await memory.cancelRequests.get(ada, project.id)).request.status).toBe('open');
      await memory.members.leave(linus, project.id);
      expect((await memory.cancelRequests.get(ada, project.id)).request).toMatchObject({
        id: first.request.id,
        status: 'lapsed',
        lapseReason: 'member_left',
      });

      const second = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });
      expect(second.awaiting).toEqual([grace.userId]);
      await memory.lifecycle.complete(ada, project.id);
      expect((await memory.cancelRequests.get(grace, project.id)).request).toMatchObject({
        id: second.request.id,
        status: 'lapsed',
        lapseReason: 'project_completed',
      });
      expect(events('project.cancel_lapsed').map(({ payload }) => payload)).toEqual([
        { requestId: first.request.id, reason: 'member_left' },
        { requestId: second.request.id, reason: 'project_completed' },
      ]);
    });
  });

  describe('a cancelled project', () => {
    it('is read-only, its open terms cancelled and its page gone', async () => {
      await fund();
      const current = (await memory.agreementRepository.current(project.id))!;
      const open = await memory.terms.propose(grace, project.id, {
        basedOnVersion: current.proposalVersion,
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 4_000 },
          { userId: grace.userId, bps: 6_000 },
        ],
        sources: current.sources.map(({ key, label, kind }) => ({ key, label, kind })),
        releaseDate: RELEASE_DATE,
      });
      await cancelByHand();

      expect(await memory.termsRepository.get(project.id, open.version)).toMatchObject({
        status: 'cancelled',
      });
      expect(events('terms.cancelled')).toMatchObject([
        { payload: { version: open.version, reason: 'project_cancelled' } },
      ]);
      // It still reads.
      expect((await memory.projects.get(grace, project.id)).project.status).toBe('cancelled');
      expect((await memory.campaigns.get(grace, project.id)).campaign.status).toBe('cancelled');
      // And changes no more.
      const { version } = await projectNow();
      for (const work of [
        () => memory.projects.update(ada, project.id, version, { title: 'Night Market II' }),
        () => memory.lifecycle.complete(ada, project.id),
        () =>
          memory.terms.propose(ada, project.id, {
            deliverables: [],
            split: [{ userId: ada.userId, bps: 10_000 }],
          }),
        () => memory.cancelRequests.request(ada, project.id, { reason: 'Again.' }),
      ]) {
        const refused = await failure(work);
        expect(refused).toBeInstanceOf(InvalidState);
        expect(refused).toMatchObject({ code: 'project_cancelled' });
      }
      const page = await failure(() =>
        memory.publicPages.view(pageToken, {
          address: '203.0.113.7',
          userAgent: 'test',
          ref: null,
          userId: null,
        }),
      );
      expect(page).toBeInstanceOf(NotFound);
      // Its sales go back to the buyers too, by a job (#144).
      expect(memory.offerJobs.jobs).toContainEqual(
        expect.objectContaining({
          name: 'sales.refund',
          payload: { projectId: project.id },
          key: `sales-refund:${project.id}`,
        }),
      );
    });

    it('cancels the shared costs not yet released, as nothing more is made (#42)', async () => {
      await fund();
      const task = await memory.tasks.create(ada, project.id, { title: 'Rent a camera' });
      const propose = async (purpose: string) =>
        (
          await memory.costs.propose(ada, project.id, {
            taskId: task.id,
            purpose,
            totalCents: 20_000,
            deadline: new Date(clock.now().getTime() + 7 * 24 * 60 * 60_000),
            shares: [
              { userId: ada.userId, amountCents: 10_000 },
              { userId: grace.userId, amountCents: 10_000 },
            ],
          })
        ).cost;
      const open = await propose('Camera rental');
      const approved = await propose('Lens rental');
      await memory.costs.approve(grace, project.id, approved.id, { version: 1 });
      await cancelByHand();

      for (const { id } of [open, approved]) {
        expect(await memory.costRepository.get(project.id, id)).toMatchObject({
          status: 'cancelled',
          lapseReason: 'project_cancelled',
        });
      }
      expect(events('cost.cancelled').map(({ payload }) => payload)).toEqual([
        { costId: open.id, version: 1, lapseReason: 'project_cancelled', status: 'cancelled' },
        { costId: approved.id, version: 1, lapseReason: 'project_cancelled', status: 'cancelled' },
      ]);
    });
  });

  describe('the 90-day rule', () => {
    const sweep = () => memory.cancelRequests.sweepShipBy();
    const at = (iso: string) => clock.set(new Date(iso));
    const quiet = { warned: 0, cancelled: 0, failed: 0 };

    it('warns 30 and 7 days before the project ships by, then cancels it and refunds its backers', async () => {
      const [ann, bo] = await fund();
      // Its week to pay long over, the campaign settled as funded.
      at('2027-07-30T23:59:00.000Z');
      await memory.collection.sweep();
      const settledAt = clock.now();
      expect(await campaignNow()).toMatchObject({ status: 'funded', settledAt });
      // Released on 2027-06-01, it ships by 2027-08-30.
      expect(await sweep()).toEqual(quiet);
      at('2027-07-31T00:17:00.000Z');
      expect(await sweep()).toEqual({ warned: 1, cancelled: 0, failed: 0 });
      expect(await sweep()).toEqual(quiet);
      at('2027-08-23T00:17:00.000Z');
      expect(await sweep()).toEqual({ warned: 1, cancelled: 0, failed: 0 });
      const warned = (days: number) => ({
        actorId: ada.userId,
        via: 'system',
        audience: { kind: 'members' },
        payload: { releaseDate: RELEASE_DATE, shipBy: '2027-08-30', cancelOn: '2027-08-30', days },
      });
      expect(events('project.ship_by_warned')).toEqual([warned(30), warned(7)]);

      // A request still open lapses as the rule cancels the project.
      const { request } = await memory.cancelRequests.request(ada, project.id, {
        reason: 'We stopped.',
      });
      at('2027-08-29T23:59:00.000Z');
      expect(await sweep()).toEqual(quiet);
      at('2027-08-30T00:17:00.000Z');
      expect(await sweep()).toEqual({ warned: 0, cancelled: 1, failed: 0 });
      expect(await projectNow()).toMatchObject({
        status: 'cancelled',
        cancelledAt: clock.now(),
        pageStatus: 'closed',
      });
      // Unsettled again, until the next sweep settles it as cancelled.
      expect(await campaignNow()).toMatchObject({
        status: 'cancelled',
        endedBy: null,
        endedAt: clock.now(),
        settledAt: null,
      });
      expect(events('project.cancelled')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'everyone' },
          payload: {
            campaignId: campaign.id,
            requestId: null,
            by: 'ship_by_rule',
            shipBy: '2027-08-30',
          },
        },
      ]);
      expect((await memory.cancelRequests.get(ada, project.id)).request).toMatchObject({
        id: request.id,
        status: 'lapsed',
        lapseReason: 'project_cancelled',
      });

      expect(await memory.collection.sweep()).toMatchObject({ settled: 1 });
      expect((await campaignNow()).settledAt).toEqual(clock.now());
      await memory.pledgeJobs.drain();
      for (const backer of [ann, bo]) {
        expect((await pledgeOf(backer.pledgeId)).status).toBe('refunded');
        const [mail] = await mailTo(backer.email);
        expect(mail?.text).toContain(
          `"Night Market" didn't ship within 90 days of its release date, so Troupe cancelled it`,
        );
      }
      expect(events('pledge.refunded')).toMatchObject([
        { payload: { reason: 'not_shipped' } },
        { payload: { reason: 'not_shipped' } },
      ]);
      expect(await sweep()).toEqual(quiet);
    });

    it('moves the date when the team agrees a later release date', async () => {
      await fund();
      at('2027-07-31T00:17:00.000Z');
      expect(await sweep()).toMatchObject({ warned: 1 });

      // Released on 2027-07-01 instead, it ships by 2027-09-29.
      await amend({ releaseDate: '2027-07-01' });
      at('2027-08-23T00:17:00.000Z');
      expect(await sweep()).toEqual(quiet);
      at('2027-08-30T00:17:00.000Z');
      expect(await sweep()).toEqual({ warned: 1, cancelled: 0, failed: 0 });
      expect(events('project.ship_by_warned').at(-1)).toMatchObject({
        payload: { releaseDate: '2027-07-01', shipBy: '2027-09-29', days: 30 },
      });
      expect((await projectNow()).status).toBe('active');
    });

    it('cancels no sooner than a week after the last warning, which a late sweep sends alone', async () => {
      await fund();
      // No sweep ran until two days before the date.
      at('2027-08-28T09:00:00.000Z');
      expect(await sweep()).toEqual({ warned: 1, cancelled: 0, failed: 0 });
      expect(events('project.ship_by_warned')).toMatchObject([
        { payload: { days: 7, shipBy: '2027-08-30', cancelOn: '2027-09-04' } },
      ]);
      at('2027-09-03T23:59:00.000Z');
      expect(await sweep()).toEqual(quiet);
      at('2027-09-04T00:17:00.000Z');
      expect(await sweep()).toEqual({ warned: 0, cancelled: 1, failed: 0 });
    });

    it("counts each project's days in its own time zone", async () => {
      await fund();
      const { version } = await projectNow();
      await memory.projects.update(ada, project.id, version, { timezone: 'Pacific/Auckland' });
      // Midday on 30 July in UTC is already 31 July in Auckland: 30 days before the date.
      at('2027-07-30T12:00:00.000Z');
      expect(await sweep()).toEqual({ warned: 1, cancelled: 0, failed: 0 });
    });

    it('leaves alone a project that is done', async () => {
      await fund();
      await memory.lifecycle.complete(ada, project.id);
      at('2027-09-30T00:17:00.000Z');
      expect(await sweep()).toEqual(quiet);
      expect((await projectNow()).status).toBe('done');
    });
  });
});
