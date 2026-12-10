import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Reward } from '../domain/campaigns.js';
import { InvalidState, NotFound, Validation } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import {
  campaignInput,
  checkoutIdOf,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { checkoutEvent, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { PLEDGE_CARD_QUEUE, pledgeEventHandlers } from './pledges.js';
import { hashSecretToken } from './secret-tokens.js';

const HOUR = 60 * 60_000;

describe('PledgeService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member, whose link brings backers. */
  let grace: Actor;
  let project: Project;
  let pageToken: string;
  let campaign: Campaign;
  /** $25 or more, for two backers. */
  let credits: Reward;
  let graceCode: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    logger = new MemoryLogger();
    ids = new SequentialIds();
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
    ({ campaign } = await launchCampaign(memory, ada, project.id, campaignInput(clock.now())));
    credits = campaign.rewards[0]!;
    graceCode = (await memory.membershipRepository.get(project.id, grace.userId))!.refCode;
    // What setting up the project told anyone is not what these tests are about.
    await memory.mail.email.clearMailbox();
    stripe.calls.length = 0;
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

  async function opened(input: Parameters<MemoryProjects['pledges']['open']>[1]) {
    const { checkoutUrl } = await memory.pledges.open(pageToken, input);
    const sessionId = checkoutIdOf(checkoutUrl);
    return {
      checkoutUrl,
      sessionId,
      pledge: await memory.pledgeRepository.byCheckoutSession(sessionId),
    };
  }

  describe('open', () => {
    it("opens a pending pledge, with a Stripe customer for the backer, and gives back Stripe's Checkout", async () => {
      const { checkoutUrl, sessionId, pledge } = await opened({
        email: ' Backer@Example.com ',
        amountCents: 3_000,
        rewardId: credits.id,
        ref: graceCode,
      });

      expect(checkoutUrl).toBe(`https://checkout.stripe.test/c/setup/${sessionId}`);
      expect(pledge).toEqual({
        id: expect.any(String) as string,
        campaignId: campaign.id,
        rewardId: credits.id,
        amountCents: 3_000,
        email: 'backer@example.com',
        refCode: graceCode,
        status: 'pending',
        stripeCustomerId: expect.stringMatching(/^cus_test_/) as string,
        checkoutSessionId: sessionId,
        checkoutExpiresAt: new Date(clock.now().getTime() + HOUR),
        setupIntentId: null,
        paymentMethodId: null,
        linkTokenHash: null,
        createdAt: clock.now(),
        updatedAt: clock.now(),
        activatedAt: null,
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
      const metadata = { troupe_project_id: project.id, troupe_pledge_id: pledge!.id };
      expect(stripe.customers.get(pledge!.stripeCustomerId)).toEqual({
        id: pledge!.stripeCustomerId,
        email: 'backer@example.com',
        metadata,
      });
      expect(stripe.checkout(sessionId)).toMatchObject({
        status: 'open',
        customerId: pledge!.stripeCustomerId,
        currency: 'usd',
        successUrl: `${TEST_WEB_ORIGIN}/p/${pageToken}?pledged=1`,
        cancelUrl: `${TEST_WEB_ORIGIN}/p/${pageToken}`,
        expiresAt: new Date(clock.now().getTime() + HOUR),
        metadata,
      });
      // Nothing is sent until Stripe saved the card.
      expect(await memory.mail.email.mailbox()).toEqual([]);
      expect(events('pledge.activated')).toEqual([]);
    });

    it('credits only a code a current member holds, and pledges without a reward', async () => {
      for (const ref of ['ZZZZ2222', 'not a code', null]) {
        const { pledge } = await opened({ email: 'backer@example.com', amountCents: 500, ref });
        expect(pledge).toMatchObject({ refCode: null, rewardId: null, amountCents: 500 });
      }
    });

    it('refuses a pledge the campaign does not take, every reason at once, before Stripe hears of it', async () => {
      const refused = async (
        input: Parameters<MemoryProjects['pledges']['open']>[1],
      ): Promise<Validation> => {
        const error: unknown = await memory.pledges.open(pageToken, input).then(
          () => null,
          (e: unknown) => e,
        );
        if (!(error instanceof Validation)) throw new Error('The pledge was not refused.');
        return error;
      };

      const broken = await refused({ email: 'nobody', amountCents: 50 });
      expect(broken.code).toBe('pledge_invalid');
      expect(broken.fieldErrors.map(({ code }) => code)).toEqual([
        'email_invalid',
        'amount_invalid',
      ]);
      expect(
        (await refused({ email: 'backer@example.com', amountCents: 1_000, rewardId: credits.id }))
          .fieldErrors,
      ).toEqual([
        {
          path: 'amountCents',
          code: 'amount_below_reward',
          message: 'This reward takes a pledge of at least $25.00.',
        },
      ]);
      expect(
        (
          await refused({ email: 'backer@example.com', amountCents: 5_000, rewardId: project.id })
        ).fieldErrors.map(({ code }) => code),
      ).toEqual(['reward_unknown']);
      expect(stripe.calls).toEqual([]);
    });

    it('holds a reward for each Checkout still open, and refuses one whose places are taken', async () => {
      const backer = { email: 'backer@example.com', amountCents: 2_500, rewardId: credits.id };
      await opened(backer);
      await pledgeWithCard(memory, stripe, pageToken, backer);
      stripe.calls.length = 0;

      const gone = memory.pledges.open(pageToken, backer);
      await expect(gone).rejects.toBeInstanceOf(InvalidState);
      await expect(gone).rejects.toMatchObject({ code: 'reward_gone' });
      expect(stripe.calls).toEqual([]);

      // The open Checkout ends in an hour, and holds the place an hour more.
      clock.advance({ hours: 2 });
      expect((await opened(backer)).pledge).toMatchObject({ status: 'pending' });
    });

    it('takes no pledge once pledging closes, nor through a page that is closed or never was', async () => {
      clock.set(new Date(campaign.deadline.getTime() - HOUR + 1));
      await expect(
        memory.pledges.open(pageToken, { email: 'backer@example.com', amountCents: 500 }),
      ).rejects.toMatchObject({ code: 'pledges_closed' });

      clock.set(new Date('2026-12-10T12:00:00.000Z'));
      await memory.pages.close(ada, project.id);
      for (const token of [pageToken, 'x'.repeat(22), 'short']) {
        await expect(
          memory.pledges.open(token, { email: 'backer@example.com', amountCents: 500 }),
        ).rejects.toBeInstanceOf(NotFound);
      }
      expect(stripe.calls).toEqual([]);
    });

    it('takes no pledge for a project without a live campaign, a project that is done, or without Stripe', async () => {
      const pledge = { email: 'backer@example.com', amountCents: 500 };
      const { project: other } = await memory.projects.create(ada, {
        title: 'Day Market',
        description: 'Another film.',
      });
      await addMember(memory, other.id, grace.userId);
      const otherToken = await readyToBack(memory, other, ada, grace);
      await expect(memory.pledges.open(otherToken, pledge)).rejects.toMatchObject({
        code: 'campaign_not_live',
      });
      await memory.campaigns.save(ada, other.id, campaignInput(clock.now()), null);
      await expect(memory.pledges.open(otherToken, pledge)).rejects.toMatchObject({
        code: 'campaign_not_live',
      });

      const off = createMemoryProjects(identity, { clock, ids, logger }, { payments: null });
      await expect(off.pledges.open(pageToken, pledge)).rejects.toMatchObject({
        code: 'stripe_off',
      });

      await memory.lifecycle.complete(ada, project.id);
      await expect(memory.pledges.open(pageToken, pledge)).rejects.toMatchObject({
        code: 'pledges_closed',
      });
    });
  });

  describe('syncCheckout', () => {
    it('makes the pledge active once Stripe saved its card, and emails the backer their own link', async () => {
      const { sessionId, pledge } = await opened({
        email: 'backer@example.com',
        amountCents: 3_000,
        rewardId: credits.id,
        ref: graceCode,
      });
      const card = stripe.saveCard(sessionId);
      clock.advance({ minutes: 4 });

      await memory.pledges.syncCheckout(sessionId);

      const active = await memory.pledgeRepository.get(pledge!.id);
      expect(active).toEqual({
        ...pledge,
        status: 'active',
        setupIntentId: expect.stringMatching(/^seti_test_/) as string,
        paymentMethodId: card,
        linkTokenHash: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        activatedAt: clock.now(),
        updatedAt: clock.now(),
      });
      const [mail, ...more] = await memory.mail.email.mailbox();
      expect(more).toEqual([]);
      expect(mail).toMatchObject({
        to: 'backer@example.com',
        template: 'pledge',
        subject: 'Your pledge to Night Market',
      });
      const token = /#token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
      expect(hashSecretToken(token ?? '')).toBe(active?.linkTokenHash);
      expect(mail?.text).toContain(`${TEST_WEB_ORIGIN}/pledges#token=${token ?? ''}`);
      expect(mail?.text).toContain('You pledged $30.00 for "Your name in the credits".');
      expect(mail?.text).toContain(
        `reaches its goal by ${campaign.deadline.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      );
      expect(events('pledge.activated')).toEqual([
        {
          audience: { kind: 'members' },
          payload: {
            pledgeId: pledge!.id,
            campaignId: campaign.id,
            amountCents: 3_000,
            rewardId: credits.id,
            refCode: graceCode,
          },
        },
      ]);

      // Stripe says it again: nothing changes, and nothing is sent twice.
      await memory.pledges.syncCheckout(sessionId);
      expect(await memory.mail.email.mailbox()).toHaveLength(1);
      expect(events('pledge.activated')).toHaveLength(1);
    });

    it('expires a pledge whose Checkout ended without a card, which frees its reward', async () => {
      const { sessionId, pledge } = await opened({
        email: 'backer@example.com',
        amountCents: 2_500,
        rewardId: credits.id,
      });
      stripe.expireCheckout(sessionId);

      await memory.pledges.syncCheckout(sessionId);

      expect(await memory.pledgeRepository.get(pledge!.id)).toMatchObject({ status: 'expired' });
      expect(await memory.pledgeRepository.held(campaign.id, clock.now())).toEqual(new Map());
      expect(await memory.mail.email.mailbox()).toEqual([]);
    });

    it("leaves a pledge whose Checkout is still open, and a Checkout that is no pledge's", async () => {
      const { sessionId, pledge } = await opened({ email: 'backer@example.com', amountCents: 500 });

      await memory.pledges.syncCheckout(sessionId);
      await memory.pledges.syncCheckout('cs_test_unknown');

      expect(await memory.pledgeRepository.get(pledge!.id)).toEqual(pledge);
    });

    it('leaves the pledge pending, and says so, while payments are off', async () => {
      const { sessionId, pledge } = await opened({ email: 'backer@example.com', amountCents: 500 });
      stripe.saveCard(sessionId);
      const off = createMemoryProjects(identity, { clock, ids, logger }, { payments: null });

      await off.pledges.syncCheckout(sessionId);

      expect(await memory.pledgeRepository.get(pledge!.id)).toMatchObject({ status: 'pending' });
      expect(logger.entries.map(({ message }) => message)).toContain(
        'pledge not synced: payments are off',
      );
    });
  });

  describe('preview and cancel', () => {
    it("shows a backer their pledge through their link, and nothing for a link that isn't one", async () => {
      const { pledgeId, token } = await pledgeWithCard(memory, stripe, pageToken, {
        email: 'backer@example.com',
        amountCents: 3_000,
        rewardId: credits.id,
      });

      expect(await memory.pledges.preview(token)).toEqual({
        pledge: await memory.pledgeRepository.get(pledgeId),
        projectTitle: 'Night Market',
        currency: 'usd',
        reward: credits,
        deadline: campaign.deadline,
        campaignStatus: 'live',
        cancellable: true,
        payableUntil: null,
      });
      for (const unknown of ['a'.repeat(43), 'short', `${token}x`]) {
        await expect(memory.pledges.preview(unknown)).rejects.toMatchObject({
          code: 'pledge_not_found',
        });
        await expect(memory.pledges.cancel(unknown)).rejects.toBeInstanceOf(NotFound);
      }
    });

    it('cancels the pledge until the deadline, queues taking its card off, and tells the members', async () => {
      const { pledgeId, token } = await pledgeWithCard(memory, stripe, pageToken, {
        email: 'backer@example.com',
        amountCents: 3_000,
        rewardId: credits.id,
        ref: graceCode,
      });
      clock.advance({ days: 2 });

      const view = await memory.pledges.cancel(token);

      expect(view.cancellable).toBe(false);
      expect(view.pledge).toMatchObject({
        status: 'cancelled',
        cancelledAt: clock.now(),
        updatedAt: clock.now(),
      });
      expect(memory.pledgeJobs.jobs).toMatchObject([
        { name: PLEDGE_CARD_QUEUE, payload: { pledgeId }, key: `pledge-card:${pledgeId}` },
      ]);
      expect(events('pledge.cancelled')).toEqual([
        {
          audience: { kind: 'members' },
          payload: {
            pledgeId,
            campaignId: campaign.id,
            amountCents: 3_000,
            rewardId: credits.id,
            refCode: graceCode,
          },
        },
      ]);
      expect(await memory.pledgeRepository.totals(campaign.id)).toMatchObject({ backers: 0 });

      // Again, it is cancelled already.
      expect(await memory.pledges.cancel(token)).toEqual(view);
      expect(memory.pledgeJobs.jobs).toHaveLength(1);
      expect(events('pledge.cancelled')).toHaveLength(1);
    });

    it('keeps the pledge once the campaign has ended', async () => {
      const { token } = await pledgeWithCard(memory, stripe, pageToken, {
        email: 'backer@example.com',
        amountCents: 500,
      });
      clock.set(campaign.deadline);

      expect((await memory.pledges.preview(token)).cancellable).toBe(false);
      const locked = memory.pledges.cancel(token);
      await expect(locked).rejects.toBeInstanceOf(InvalidState);
      await expect(locked).rejects.toMatchObject({ code: 'pledge_locked' });
    });
  });

  describe('releaseCard', () => {
    it("takes a cancelled pledge's card off in Stripe, and leaves an active pledge's on", async () => {
      const kept = await pledgeWithCard(memory, stripe, pageToken, {
        email: 'keeper@example.com',
        amountCents: 500,
      });
      const { pledgeId, token } = await pledgeWithCard(memory, stripe, pageToken, {
        email: 'leaver@example.com',
        amountCents: 500,
      });
      await memory.pledges.cancel(token);
      const { paymentMethodId } = (await memory.pledgeRepository.get(pledgeId))!;
      const { paymentMethodId: keptCard } = (await memory.pledgeRepository.get(kept.pledgeId))!;

      await memory.pledges.releaseCard(pledgeId);
      await memory.pledges.releaseCard(kept.pledgeId);

      expect(stripe.cards.get(paymentMethodId!)).toEqual({ customerId: null });
      expect(stripe.cards.get(keptCard!)?.customerId).not.toBeNull();
      // Again, it is off already.
      await memory.pledges.releaseCard(pledgeId);
      expect(stripe.cards.get(paymentMethodId!)).toEqual({ customerId: null });
    });
  });

  describe('pledgeEventHandlers', () => {
    it("is run for a setup Checkout's end at the platform endpoint, and for nothing else", async () => {
      const [handler] = pledgeEventHandlers(memory.pledges);
      const { sessionId, pledge } = await opened({ email: 'backer@example.com', amountCents: 500 });
      stripe.saveCard(sessionId);
      const event = (
        changes: Partial<StoredStripeEvent>,
        mode = 'setup',
        type:
          'checkout.session.completed' | 'checkout.session.expired' = 'checkout.session.completed',
      ): StoredStripeEvent => ({
        id: 'evt_test_1',
        endpoint: 'platform',
        type,
        account: null,
        payload: checkoutEvent(type, sessionId, { mode }).payload,
        createdAt: clock.now(),
        receivedAt: clock.now(),
        status: 'pending',
        attempts: 0,
        lastError: null,
        processedAt: null,
        ...changes,
      });

      expect(handler).toMatchObject({
        name: 'pledges',
        types: ['checkout.session.completed', 'checkout.session.expired'],
      });
      await handler?.handle(event({ endpoint: 'connect', account: 'acct_test_1' }));
      await handler?.handle(event({}, 'payment'));
      expect(await memory.pledgeRepository.get(pledge!.id)).toMatchObject({ status: 'pending' });

      await handler?.handle(event({}));
      expect(await memory.pledgeRepository.get(pledge!.id)).toMatchObject({ status: 'active' });
    });
  });
});
