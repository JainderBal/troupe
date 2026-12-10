import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Pledge } from '../domain/campaigns.js';
import { PAY_WINDOW_MS } from '../domain/collection.js';
import { Forbidden } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { chargePledgeJob, refundPledgeJob } from '../jobs/collection.js';
import { registerJobs } from '../jobs/definition.js';
import { releasePledgeCardJob } from '../jobs/pledges.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import {
  campaignInput,
  checkoutIdOf,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
  type SavedPledge,
} from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { cardFee, checkoutEvent, FakePayments, paymentEvent } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { CHARGE_PLEDGE_QUEUE, collectionEventHandlers, REFUND_PLEDGE_QUEUE } from './collection.js';
import { PLEDGE_CARD_QUEUE } from './pledges.js';
import { hashSecretToken } from './secret-tokens.js';

/** Where a signed-in test user's verified email goes. */
const devEmail = (name: string) => `${name}@dev.troupe.localhost`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A backer's pledge, with the card they saved for it. */
interface Backer extends SavedPledge {
  readonly email: string;
  readonly card: string;
}

describe('CollectionService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  let project: Project;
  let pageToken: string;
  /** $50 to reach by its deadline, 30 days away. */
  let campaign: Campaign;
  let collectUntil: Date;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    }));
    await addMember(memory, project.id, grace.userId);
    pageToken = await readyToBack(memory, project, ada, grace);
    ({ campaign } = await launchCampaign(
      memory,
      ada,
      project.id,
      campaignInput(clock.now(), { goalCents: 5_000 }),
    ));
    collectUntil = new Date(campaign.deadline.getTime() + PAY_WINDOW_MS);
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

  /** A backer pledges `amountCents` without a reward, and saves a card. */
  async function back(name: string, amountCents: number): Promise<Backer> {
    const email = `${name}@example.com`;
    const saved = await pledgeWithCard(memory, stripe, pageToken, { email, amountCents });
    return { ...saved, email, card: (await pledgeOf(saved.pledgeId)).paymentMethodId! };
  }

  async function pledgeOf(pledgeId: string): Promise<Pledge> {
    const pledge = await memory.pledgeRepository.get(pledgeId);
    if (pledge === null) throw new Error(`No pledge ${pledgeId}.`);
    return pledge;
  }

  async function now(): Promise<Campaign> {
    return (await memory.campaignRepository.get(campaign.id))!;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  /** The emails one backer was sent after pledging, newest first. */
  async function mailTo(backer: Backer) {
    return (await memory.mail.email.mailbox()).filter(
      ({ to, template }) => to === backer.email && template !== 'pledge',
    );
  }

  /** The link's token in the newest email a backer was sent. */
  async function linkIn(backer: Backer): Promise<string> {
    const [newest] = await mailTo(backer);
    const token = /#token=([\w-]+)/.exec(newest?.text ?? '')?.[1];
    if (token === undefined) throw new Error(`No link in ${String(newest?.template)}.`);
    return token;
  }

  function made(name: string): string[] {
    return stripe.calls.filter((call) => call.startsWith(name));
  }

  /** The deadline comes, the sweep closes the campaign, and the jobs it queued run. */
  async function closeAndCharge(): Promise<void> {
    clock.set(campaign.deadline);
    await memory.collection.sweep();
    await memory.pledgeJobs.drain();
  }

  /** Stripe's webhook about a payment or a Checkout, as the event dispatcher hands it over. */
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

  async function deliver(event: StoredStripeEvent): Promise<void> {
    for (const handler of collectionEventHandlers(memory.collection)) {
      if (handler.types.includes(event.type)) await handler.handle(event);
    }
  }

  function paymentWebhook(type: string, paymentIntentId: string): StoredStripeEvent {
    const { payload } = paymentEvent({ type });
    return stripeEvent(type, {
      ...payload,
      data: { object: { id: paymentIntentId, object: 'payment_intent' } },
    });
  }

  function checkoutWebhook(sessionId: string, mode = 'payment'): StoredStripeEvent {
    const type = 'checkout.session.completed';
    return stripeEvent(type, checkoutEvent(type, sessionId, { mode }).payload);
  }

  describe('closing at the deadline', () => {
    it('leaves a live campaign taking pledges until its deadline', async () => {
      await back('ann', 5_000);
      clock.set(new Date(campaign.deadline.getTime() - 1));

      expect(await memory.collection.sweep()).toEqual({
        closed: 0,
        settled: 0,
        restarted: 0,
        failed: 0,
      });
      expect((await now()).status).toBe('live');
      expect(made('createOffSessionPayment')).toEqual([]);
    });

    it('lets every pledge go under the goal: nothing is charged, and every card is taken off', async () => {
      const [ann, bo] = [await back('ann', 1_000), await back('bo', 2_000)];
      await memory.mail.email.clearMailbox();
      clock.set(campaign.deadline);

      expect(await memory.collection.sweep()).toMatchObject({ closed: 1, failed: 0 });
      expect(await now()).toMatchObject({
        status: 'failed',
        endedAt: campaign.deadline,
        collectUntil: null,
        version: campaign.version + 1,
      });
      for (const backer of [ann, bo]) {
        expect(await pledgeOf(backer.pledgeId)).toMatchObject({
          status: 'released',
          endedAt: campaign.deadline,
          paymentIntentId: null,
        });
      }

      expect(await memory.pledgeJobs.drain()).toEqual({ completed: 2, retried: 0, failed: 0 });
      expect(made('createOffSessionPayment')).toEqual([]);
      for (const backer of [ann, bo]) {
        expect(stripe.cards.get(backer.card)).toEqual({ customerId: null });
        const [mail, ...more] = await mailTo(backer);
        expect(more).toEqual([]);
        expect(mail).toMatchObject({
          template: 'pledge-ended',
          subject: 'Your pledge to Night Market was not charged',
        });
        expect(mail?.text).toContain("didn't reach its goal by its deadline");
      }
      expect(events('campaign.failed')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            campaignId: campaign.id,
            version: campaign.version + 1,
            goalCents: 5_000,
            currency: 'usd',
            reason: 'goal_not_reached',
            pledgedCents: 3_000,
          },
        },
      ]);
      expect(events('pledge.released')).toHaveLength(2);

      // Closed already: a later sweep, and the deadline job, change nothing.
      clock.advance({ minutes: 5 });
      expect(await memory.collection.sweep()).toMatchObject({ closed: 0, restarted: 0 });
      await memory.collection.close(campaign.id);
      expect(events('campaign.failed')).toHaveLength(1);
    });

    it('charges every active pledge once at or over the goal, and is funded once it collected it', async () => {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      await memory.pledges.cancel((await back('cy', 4_000)).token);
      await memory.mail.email.clearMailbox();
      clock.set(campaign.deadline);

      await memory.collection.sweep();
      expect(await now()).toMatchObject({ status: 'collecting', collectUntil, endedAt: null });
      const hour = campaign.deadline.toISOString().slice(0, 13);
      expect(
        memory.pledgeJobs.jobs.filter(({ name }) => name === CHARGE_PLEDGE_QUEUE),
      ).toMatchObject([
        { payload: { pledgeId: ann.pledgeId }, key: `pledge.charge:${ann.pledgeId}:${hour}` },
        { payload: { pledgeId: bo.pledgeId }, key: `pledge.charge:${bo.pledgeId}:${hour}` },
      ]);

      clock.advance({ minutes: 1 });
      await memory.pledgeJobs.drain();
      const paidAt = clock.now();
      for (const [backer, amountCents] of [
        [ann, 3_000],
        [bo, 2_000],
      ] as const) {
        const pledge = await pledgeOf(backer.pledgeId);
        expect(pledge).toMatchObject({ status: 'paid', paidAt });
        expect(stripe.offSessionPayments.get(pledge.paymentIntentId!)).toMatchObject({
          customerId: pledge.stripeCustomerId,
          paymentMethodId: backer.card,
          amountCents,
          currency: 'usd',
          description: 'Your pledge to Night Market',
          status: 'succeeded',
          idempotencyKey: `pledge:${pledge.id}:payment`,
          metadata: {
            troupe_project_id: project.id,
            troupe_income_kind: 'pledge',
            troupe_source_key: campaign.sourceKey,
            troupe_origin_id: pledge.id,
          },
        });
        // Paid, the card is no longer needed.
        expect(stripe.cards.get(backer.card)).toEqual({ customerId: null });
        const [mail] = await mailTo(backer);
        expect(mail).toMatchObject({
          template: 'pledge-paid',
          subject: 'Your pledge to Night Market is paid',
        });
      }
      expect(made('createOffSessionPayment')).toHaveLength(2);
      expect(await now()).toMatchObject({ status: 'funded', endedAt: paidAt });
      expect(events('pledge.paid')).toHaveLength(2);
      expect(events('campaign.funded')).toEqual([
        {
          actorId: ada.userId,
          via: 'system',
          audience: { kind: 'members' },
          payload: {
            campaignId: campaign.id,
            version: campaign.version + 2,
            goalCents: 5_000,
            currency: 'usd',
            collectedCents: 5_000,
          },
        },
      ]);

      // The ledger records each charge, and the fee Stripe kept, as Stripe's webhooks come.
      for (const backer of [ann, bo]) {
        const { paymentIntentId, amountCents } = await pledgeOf(backer.pledgeId);
        await memory.ledger.recordPayment(paymentIntentId!);
        expect(await memory.incomeRepository.byPaymentIntent(paymentIntentId!)).toMatchObject({
          projectId: project.id,
          kind: 'pledge',
          originId: backer.pledgeId,
          amountCents,
          settlement: { feeCents: cardFee(amountCents) },
        });
      }
    });

    it('charges a pledge once however often its job runs, alongside itself too', async () => {
      const ann = await back('ann', 5_000);
      clock.set(campaign.deadline);
      await memory.collection.sweep();

      await Promise.all([
        memory.collection.charge(ann.pledgeId),
        memory.collection.charge(ann.pledgeId),
      ]);
      await memory.collection.charge(ann.pledgeId);
      await memory.pledgeJobs.drain();

      expect(stripe.offSessionPayments.size).toBe(1);
      const [payment] = [...stripe.offSessionPayments.values()];
      expect(await pledgeOf(ann.pledgeId)).toMatchObject({
        status: 'paid',
        paymentIntentId: payment?.id,
      });
      expect(await stripe.retrievePayment(payment!.id)).toMatchObject({
        status: 'succeeded',
        amountCents: 5_000,
      });
      expect(events('pledge.paid')).toHaveLength(1);
      expect(events('campaign.funded')).toHaveLength(1);
    });

    it("counts a card saved by the deadline whose webhook hasn't come, and ends Checkouts still open", async () => {
      const ann = await back('ann', 3_000);
      const late = await memory.pledges.open(pageToken, {
        email: 'bo@example.com',
        amountCents: 2_000,
      });
      const open = await memory.pledges.open(pageToken, {
        email: 'cy@example.com',
        amountCents: 900,
      });
      // Bo saved a card just in time; Stripe's webhook is on its way.
      stripe.saveCard(checkoutIdOf(late.checkoutUrl));
      clock.set(campaign.deadline);

      await memory.collection.sweep();
      expect(stripe.checkout(checkoutIdOf(open.checkoutUrl)).status).toBe('expired');
      const bo = await memory.pledgeRepository.byCheckoutSession(checkoutIdOf(late.checkoutUrl));
      const cy = await memory.pledgeRepository.byCheckoutSession(checkoutIdOf(open.checkoutUrl));
      expect(cy?.status).toBe('expired');
      expect(bo?.status).toBe('active');

      await memory.pledgeJobs.drain();
      expect((await pledgeOf(ann.pledgeId)).status).toBe('paid');
      expect((await pledgeOf(bo!.id)).status).toBe('paid');
      expect((await now()).status).toBe('funded');
    });

    it('closes the campaign on a later sweep when Stripe is down at its deadline', async () => {
      await memory.pledges.open(pageToken, { email: 'cy@example.com', amountCents: 900 });
      clock.set(campaign.deadline);
      stripe.failing = new Error('Stripe is down');

      expect(await memory.collection.sweep()).toMatchObject({ closed: 0, failed: 1 });
      expect((await now()).status).toBe('live');
      expect(logger.entries).toContainEqual(
        expect.objectContaining({ level: 'warn', message: 'campaign not closed yet' }),
      );

      stripe.failing = null;
      clock.advance({ minutes: 5 });
      expect(await memory.collection.sweep()).toMatchObject({ closed: 1, failed: 0 });
      expect((await now()).status).toBe('failed');
    });
  });

  describe('a failed charge', () => {
    async function declined(): Promise<{ ann: Backer; bo: Backer }> {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      stripe.cardOutcomes.set(ann.card, { status: 'failed', code: 'card_declined' });
      await memory.mail.email.clearMailbox();
      await closeAndCharge();
      return { ann, bo };
    }

    it('emails the backer a new link to pay within the week, and nothing about their card', async () => {
      const { ann, bo } = await declined();

      const pledge = await pledgeOf(ann.pledgeId);
      expect(pledge).toMatchObject({
        status: 'payment_failed',
        chargeFailure: 'card_declined',
        paidAt: null,
      });
      expect((await pledgeOf(bo.pledgeId)).status).toBe('paid');
      expect(await now()).toMatchObject({ status: 'collecting', collectUntil });
      // The card stays on, in case the backer pays with it after all.
      expect(stripe.cards.get(ann.card)?.customerId).not.toBeNull();

      const [mail, ...more] = await mailTo(ann);
      expect(more).toEqual([]);
      expect(mail).toMatchObject({
        template: 'pledge-payment-failed',
        subject: "Your pledge to Night Market couldn't be charged",
      });
      expect(mail?.text).toContain('2027-01-16 10:00 UTC');
      expect(mail?.text).toContain(`${TEST_WEB_ORIGIN}/pledges#token=`);
      expect(mail?.text).not.toContain(ann.card);
      expect(mail?.html).not.toContain(ann.card);

      // The new link replaces the one sent before.
      const token = await linkIn(ann);
      expect(hashSecretToken(token)).toBe(pledge.linkTokenHash);
      await expect(memory.pledges.preview(ann.token)).rejects.toMatchObject({
        code: 'pledge_not_found',
      });
      expect(await memory.pledges.preview(token)).toMatchObject({
        campaignStatus: 'collecting',
        cancellable: false,
        payableUntil: collectUntil,
      });
      expect(events('pledge.payment_failed')).toMatchObject([
        { payload: { pledgeId: ann.pledgeId, reason: 'card_declined' } },
      ]);
    });

    it('still charges a backer who asked to be forgotten, and emails them nothing (#58)', async () => {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      stripe.cardOutcomes.set(ann.card, { status: 'failed', code: 'card_declined' });
      const forgotten = { ...(await pledgeOf(ann.pledgeId)), email: null };
      await memory.unitOfWork.run(() => memory.pledgeRepository.update(forgotten));
      await memory.mail.email.clearMailbox();

      await closeAndCharge();

      expect(await pledgeOf(ann.pledgeId)).toMatchObject({
        status: 'payment_failed',
        email: null,
      });
      expect((await pledgeOf(bo.pledgeId)).status).toBe('paid');
      expect(await mailTo(ann)).toEqual([]);
      expect(events('pledge.payment_failed')).toMatchObject([
        { payload: { pledgeId: ann.pledgeId, reason: 'card_declined' } },
      ]);
    });

    it('takes payment through Checkout within the week, which counts towards the goal', async () => {
      const { ann } = await declined();
      const token = await linkIn(ann);
      clock.advance({ days: 2 });

      const { checkoutUrl } = await memory.collection.pay(token);
      const sessionId = checkoutIdOf(checkoutUrl);
      const pledge = await pledgeOf(ann.pledgeId);
      expect(pledge).toMatchObject({
        payCheckoutSessionId: sessionId,
        payCheckoutExpiresAt: new Date(clock.now().getTime() + DAY),
        payAttempts: 1,
      });
      expect(stripe.paymentCheckout(sessionId)).toMatchObject({
        status: 'open',
        customerId: pledge.stripeCustomerId,
        amountCents: 3_000,
        currency: 'usd',
        description: 'Your pledge to Night Market',
        successUrl: `${TEST_WEB_ORIGIN}/pledges?paid=1`,
        cancelUrl: `${TEST_WEB_ORIGIN}/pledges`,
        expiresAt: new Date(clock.now().getTime() + DAY),
        metadata: { troupe_project_id: project.id, troupe_pledge_id: ann.pledgeId },
        paymentMetadata: { troupe_income_kind: 'pledge', troupe_origin_id: ann.pledgeId },
      });
      // The backer's token never reaches Stripe.
      expect(JSON.stringify(stripe.paymentCheckout(sessionId))).not.toContain(token);

      const paymentIntentId = stripe.payCheckout(sessionId);
      await deliver(checkoutWebhook(sessionId));
      // The payment's own webhook, which may come first or after, changes nothing more.
      await deliver(paymentWebhook('payment_intent.succeeded', paymentIntentId));

      expect(await pledgeOf(ann.pledgeId)).toMatchObject({
        status: 'paid',
        paymentIntentId,
        paidAt: clock.now(),
      });
      expect(await now()).toMatchObject({ status: 'funded', endedAt: clock.now() });
      expect(events('pledge.paid')).toHaveLength(2);
      expect(events('campaign.funded')).toHaveLength(1);
      await expect(memory.collection.pay(token)).rejects.toMatchObject({ code: 'pledge_paid' });
    });

    it('opens a new Checkout each time, ending the one before, so the pledge is paid once', async () => {
      const { ann } = await declined();
      const token = await linkIn(ann);

      const first = checkoutIdOf((await memory.collection.pay(token)).checkoutUrl);
      const second = checkoutIdOf((await memory.collection.pay(token)).checkoutUrl);
      expect(second).not.toBe(first);
      expect(stripe.paymentCheckout(first).status).toBe('expired');
      expect(await pledgeOf(ann.pledgeId)).toMatchObject({
        payCheckoutSessionId: second,
        payAttempts: 2,
      });

      // Paid on the newest Checkout, before its webhook came: asking again finds it paid.
      const paymentIntentId = stripe.payCheckout(second);
      await expect(memory.collection.pay(token)).rejects.toMatchObject({ code: 'pledge_paid' });
      expect(await pledgeOf(ann.pledgeId)).toMatchObject({ status: 'paid', paymentIntentId });
      await deliver(checkoutWebhook(second));
      expect(events('pledge.paid')).toHaveLength(2);
    });

    it('opens no Checkout for a pledge with nothing to pay, nor once the week is over', async () => {
      const { ann, bo } = await declined();
      await expect(memory.collection.pay('a'.repeat(43))).rejects.toMatchObject({
        code: 'pledge_not_found',
      });
      await expect(memory.collection.pay('short')).rejects.toMatchObject({
        code: 'pledge_not_found',
      });
      await expect(memory.collection.pay(bo.token)).rejects.toMatchObject({ code: 'pledge_paid' });

      clock.set(new Date(collectUntil.getTime() - 30 * MINUTE));
      await expect(memory.collection.pay(await linkIn(ann))).rejects.toMatchObject({
        code: 'payment_window_closed',
      });
      expect(made('createPaymentCheckout')).toEqual([]);
    });

    it('drops the pledge once the week is over, and refunds what was paid when the goal is missed', async () => {
      const { ann, bo } = await declined();
      const paid = await pledgeOf(bo.pledgeId);
      await memory.ledger.recordPayment(paid.paymentIntentId!);
      await memory.mail.email.clearMailbox();
      clock.set(collectUntil);

      expect(await memory.collection.sweep()).toMatchObject({ settled: 1, failed: 0 });
      expect(await now()).toMatchObject({
        status: 'failed',
        endedAt: collectUntil,
        settledAt: collectUntil,
      });
      expect(await pledgeOf(ann.pledgeId)).toMatchObject({
        status: 'dropped',
        endedAt: collectUntil,
      });
      expect(events('campaign.failed')).toMatchObject([
        { payload: { reason: 'not_collected', collectedCents: 2_000 } },
      ]);

      await memory.pledgeJobs.drain();
      const refund = 2_000 - cardFee(2_000);
      expect(await pledgeOf(bo.pledgeId)).toMatchObject({
        status: 'refunded',
        refundedCents: refund,
        refundId: expect.stringMatching(/^re_/) as string,
        endedAt: collectUntil,
      });
      expect(stripe.cards.get(ann.card)).toEqual({ customerId: null });
      const [dropped] = await mailTo(ann);
      expect(dropped).toMatchObject({ template: 'pledge-ended' });
      expect(dropped?.text).toContain('The week to pay your pledge of $30.00');
      const [refunded] = await mailTo(bo);
      expect(refunded).toMatchObject({
        template: 'pledge-refunded',
        subject: 'Your pledge to Night Market was refunded',
      });
      expect(refunded?.text).toContain(`$19.12 is on its way back to your card`);
      expect(refunded?.text).toContain('less the $0.88 Stripe kept as its fee');
      expect(events('pledge.dropped')).toHaveLength(1);
      expect(events('pledge.refunded')).toMatchObject([
        { payload: { pledgeId: bo.pledgeId, refundedCents: refund } },
      ]);

      // The ledger shows the refund once Stripe's webhook for it comes.
      const income = await memory.incomeRepository.byPaymentIntent(paid.paymentIntentId!);
      await memory.ledger.syncCharge(income!.chargeId);
      expect(await memory.incomeRepository.byPaymentIntent(paid.paymentIntentId!)).toMatchObject({
        refundedCents: refund,
        status: 'partially_refunded',
      });
    });

    it('is funded at the end of the week when what was paid reached the goal, dropping the rest', async () => {
      const [ann, bo, cy] = [
        await back('ann', 5_000),
        await back('bo', 1_000),
        await back('cy', 1_000),
      ];
      stripe.cardOutcomes.set(bo.card, { status: 'failed', code: 'insufficient_funds' });
      await closeAndCharge();
      expect((await pledgeOf(ann.pledgeId)).status).toBe('paid');
      expect((await pledgeOf(cy.pledgeId)).status).toBe('paid');
      expect((await now()).status).toBe('funded');

      clock.set(collectUntil);
      await memory.collection.sweep();
      expect(await now()).toMatchObject({ status: 'funded', settledAt: collectUntil });
      expect((await pledgeOf(bo.pledgeId)).status).toBe('dropped');
      expect(events('campaign.funded')).toHaveLength(1);
      expect(memory.pledgeJobs.jobs.filter(({ name }) => name === REFUND_PLEDGE_QUEUE)).toEqual([]);
      expect(await memory.collection.sweep()).toMatchObject({ settled: 0 });
    });
  });

  describe('a charge waiting on the bank', () => {
    it('ends as Stripe says, and the week is not settled while it waits', async () => {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      stripe.cardOutcomes.set(ann.card, { status: 'processing' });
      stripe.cardOutcomes.set(bo.card, { status: 'processing' });
      await closeAndCharge();
      const [annPayment, boPayment] = [
        (await pledgeOf(ann.pledgeId)).paymentIntentId!,
        (await pledgeOf(bo.pledgeId)).paymentIntentId!,
      ];
      expect((await pledgeOf(ann.pledgeId)).status).toBe('charging');

      stripe.finishPayment(annPayment, { status: 'succeeded' });
      await deliver(paymentWebhook('payment_intent.succeeded', annPayment));
      expect((await pledgeOf(ann.pledgeId)).status).toBe('paid');

      clock.set(collectUntil);
      expect(await memory.collection.sweep()).toMatchObject({ settled: 0, failed: 1 });
      expect((await now()).status).toBe('collecting');

      stripe.finishPayment(boPayment, { status: 'failed', code: 'authentication_required' });
      await deliver(paymentWebhook('payment_intent.payment_failed', boPayment));
      expect(await pledgeOf(bo.pledgeId)).toMatchObject({
        status: 'payment_failed',
        chargeFailure: 'authentication_required',
      });
      clock.advance({ minutes: 5 });
      expect(await memory.collection.sweep()).toMatchObject({ settled: 1, failed: 0 });
      expect((await now()).status).toBe('failed');
      expect((await pledgeOf(bo.pledgeId)).status).toBe('dropped');
    });
  });

  describe('jobs that gave up', () => {
    it('charges a pledge whose job gave up while Stripe was down, an hour on', async () => {
      const ann = await back('ann', 5_000);
      clock.set(campaign.deadline);
      await memory.collection.sweep();
      stripe.failing = new Error('Stripe is down');
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await memory.pledgeJobs.drain();
        clock.advance({ minutes: 16 });
      }
      expect(memory.pledgeJobs.jobs.find(({ name }) => name === CHARGE_PLEDGE_QUEUE)).toMatchObject(
        { state: 'failed', attempts: 5 },
      );
      expect((await pledgeOf(ann.pledgeId)).status).toBe('active');

      stripe.failing = null;
      clock.set(new Date(campaign.deadline.getTime() + 2 * HOUR));
      expect(await memory.collection.sweep()).toMatchObject({ restarted: 1 });
      // Not again within the hour.
      expect(await memory.collection.sweep()).toMatchObject({ restarted: 0 });
      await memory.pledgeJobs.drain();
      expect((await pledgeOf(ann.pledgeId)).status).toBe('paid');
      expect(stripe.offSessionPayments.size).toBe(1);
    });

    it("waits for the ledger to record a payment's fee before refunding it", async () => {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      stripe.cardOutcomes.set(ann.card, { status: 'failed', code: 'card_declined' });
      await closeAndCharge();
      clock.set(collectUntil);
      await memory.collection.sweep();

      expect(await memory.pledgeJobs.drain()).toMatchObject({ retried: 1 });
      expect((await pledgeOf(bo.pledgeId)).status).toBe('paid');
      expect(made('refundPayment')).toEqual([]);

      await memory.ledger.recordPayment((await pledgeOf(bo.pledgeId)).paymentIntentId!);
      clock.advance({ minutes: 1 });
      expect(await memory.pledgeJobs.drain()).toMatchObject({ completed: 1 });
      expect((await pledgeOf(bo.pledgeId)).status).toBe('refunded');

      // Refunded once, however often it runs.
      await memory.collection.refund(bo.pledgeId);
      expect(made('refundPayment')).toHaveLength(1);
      expect(events('pledge.refunded')).toHaveLength(1);
    });

    it('refunds nothing of a disputed payment: the bank settles it', async () => {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      stripe.cardOutcomes.set(ann.card, { status: 'failed', code: 'card_declined' });
      await closeAndCharge();
      const { paymentIntentId } = await pledgeOf(bo.pledgeId);
      await memory.ledger.recordPayment(paymentIntentId!);
      const income = await memory.incomeRepository.byPaymentIntent(paymentIntentId!);
      stripe.dispute(income!.chargeId);
      await memory.ledger.syncCharge(income!.chargeId);
      clock.set(collectUntil);
      await memory.collection.sweep();

      await memory.collection.refund(bo.pledgeId);
      expect((await pledgeOf(bo.pledgeId)).status).toBe('paid');
      expect(made('refundPayment')).toEqual([]);
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'pledge not refunded: its payment is disputed',
        }),
      );
    });
  });

  describe('cancelling the campaign', () => {
    it('lets every pledge go as an owner cancels it: nothing is charged, every card is taken off', async () => {
      const [ann, bo] = [await back('ann', 3_000), await back('bo', 2_000)];
      const open = await memory.pledges.open(pageToken, {
        email: 'cy@example.com',
        amountCents: 900,
      });
      await memory.mail.email.clearMailbox();
      clock.advance({ days: 3 });

      const view = await memory.campaigns.cancel(ada, project.id, campaign.version);
      expect(view.campaign).toMatchObject({
        status: 'cancelled',
        endedAt: clock.now(),
        endedBy: ada.userId,
        version: campaign.version + 1,
      });
      expect(view.totals).toMatchObject({ backers: 0, pledgedCents: 0 });
      await memory.pledgeJobs.drain();
      for (const backer of [ann, bo]) {
        expect((await pledgeOf(backer.pledgeId)).status).toBe('released');
        expect(stripe.cards.get(backer.card)).toEqual({ customerId: null });
        const [mail] = await mailTo(backer);
        expect(mail?.text).toContain('The team cancelled the campaign for "Night Market"');
      }
      expect(events('campaign.cancelled')).toEqual([
        {
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { campaignId: campaign.id, version: campaign.version + 1 },
        },
      ]);
      expect(events('pledge.released')).toHaveLength(2);

      // A card saved on a Checkout still open is let go as soon as Stripe says so.
      const sessionId = checkoutIdOf(open.checkoutUrl);
      const card = stripe.saveCard(sessionId);
      await memory.pledges.syncCheckout(sessionId);
      expect(await memory.pledgeRepository.byCheckoutSession(sessionId)).toMatchObject({
        status: 'released',
        paymentMethodId: card,
        linkTokenHash: null,
      });
      await memory.pledgeJobs.drain();
      expect(stripe.cards.get(card)).toEqual({ customerId: null });
      const [late] = (await memory.mail.email.mailbox()).filter(
        ({ to }) => to === 'cy@example.com',
      );
      expect(late).toMatchObject({ template: 'pledge-ended' });

      // Nothing is left to close at the deadline.
      clock.set(campaign.deadline);
      expect(await memory.collection.sweep()).toMatchObject({ closed: 0 });
      expect(made('createOffSessionPayment')).toEqual([]);
    });

    it('takes an owner, in the web app, as of the version they saw, before the deadline', async () => {
      await expect(
        memory.campaigns.cancel(grace, project.id, campaign.version),
      ).rejects.toMatchObject({ code: 'not_allowed' });
      await expect(
        memory.campaigns.cancel(agent(ada), project.id, campaign.version),
      ).rejects.toBeInstanceOf(Forbidden);
      await expect(
        memory.campaigns.cancel(ada, project.id, campaign.version - 1),
      ).rejects.toMatchObject({ code: 'stale_version' });

      clock.set(campaign.deadline);
      await expect(
        memory.campaigns.cancel(ada, project.id, campaign.version),
      ).rejects.toMatchObject({ code: 'campaign_not_live' });
      expect((await now()).status).toBe('live');
    });
  });

  describe('telling the members', () => {
    /** The campaign notifications someone has, newest first, with who they show did it. */
    async function told(actor: Actor) {
      const page = await memory.notifications.list(actor, { limit: 100 });
      return page.items
        .filter(({ notification }) => notification.type === 'campaign_ended')
        .map(({ notification: { data }, actor: shown }) => ({ data, by: shown?.id ?? null }));
    }

    it('tells everyone who works in the project once the campaign is funded, and nobody still joining', async () => {
      const linus = await signIn('linus');
      await addMember(memory, project.id, linus.userId, 'joining');
      await back('ann', 5_000);
      await closeAndCharge();
      await memory.relayEvents();

      const funded = { data: { campaignId: campaign.id, outcome: 'funded' }, by: null };
      expect(await told(ada)).toEqual([funded]);
      expect(await told(grace)).toEqual([funded]);
      await expect(memory.notifications.list(linus, { limit: 100 })).resolves.toMatchObject({
        items: [],
      });
      const mails = (await memory.mail.email.mailbox()).filter(
        ({ template }) => template === 'campaign-ended',
      );
      expect(mails.map(({ to }) => to).sort()).toEqual([devEmail('ada'), devEmail('grace')].sort());
      expect(mails[0]?.subject).toBe('Night Market is funded');
    });

    it('tells the other members an owner cancelled it, and who did, and when it fails', async () => {
      await memory.campaigns.cancel(ada, project.id, campaign.version);
      await memory.relayEvents();

      expect(await told(ada)).toEqual([]);
      expect(await told(grace)).toEqual([
        { data: { campaignId: campaign.id, outcome: 'cancelled' }, by: ada.userId },
      ]);
    });
  });

  describe('collectionEventHandlers', () => {
    it('takes payments and payment-mode Checkouts at the platform endpoint, and nothing else', async () => {
      expect(
        collectionEventHandlers(memory.collection).map(({ name, types }) => ({ name, types })),
      ).toEqual([
        {
          name: 'collection.payments',
          types: ['payment_intent.succeeded', 'payment_intent.payment_failed'],
        },
        { name: 'collection.checkouts', types: ['checkout.session.completed'] },
      ]);

      const sale = stripe.pay({ amountCents: 1_000 });
      const before = stripe.calls.length;
      await deliver(paymentWebhook('payment_intent.succeeded', sale.id));
      await deliver({
        ...paymentWebhook('payment_intent.succeeded', sale.id),
        endpoint: 'connect',
      });
      await deliver(checkoutWebhook('cs_test_setup', 'setup'));
      await deliver(checkoutWebhook('cs_test_unknown'));
      // A payment that is no pledge's is read, and left alone.
      expect(stripe.calls.slice(before)).toEqual([
        `retrievePayment ${sale.id}`,
        'retrievePaymentCheckout cs_test_unknown',
      ]);
      expect(events('pledge.paid')).toEqual([]);
    });
  });

  it('queues taking off the card of a pledge paid or dropped, once', async () => {
    const ann = await back('ann', 5_000);
    await closeAndCharge();
    expect(memory.pledgeJobs.jobs.filter(({ name }) => name === PLEDGE_CARD_QUEUE)).toMatchObject([
      {
        payload: { pledgeId: ann.pledgeId },
        key: `pledge-card:${ann.pledgeId}`,
        state: 'completed',
      },
    ]);
  });
});
