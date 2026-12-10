import { z } from 'zod';
import {
  assertRewardLeft,
  assertTakingPledges,
  type Campaign,
  type CampaignStatus,
  cancellable,
  checkPledge,
  isPledgeToken,
  type Pledge,
  PLEDGE_CHECKOUT_MS,
  pledgeNotFound,
  type PledgeInput,
  type Reward,
} from '../domain/campaigns.js';
import { cardReleasable, payableUntil, releasedPledge } from '../domain/collection.js';
import { InvalidState } from '../domain/errors.js';
import { systemActor } from '../domain/events.js';
import { parseRefCode } from '../domain/memberships.js';
import { type Currency, formatMoney } from '../domain/money.js';
import type { Project } from '../domain/projects.js';
import { isPageToken, pageNotFound } from '../domain/public-pages.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Payments, SetupCheckoutState } from '../ports/payments.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { EmailService } from './email/email-service.js';
import { pledgeEmail, pledgeEndedEmail } from './email/pledge.js';
import type { EventRecorder } from './events.js';
import { hashSecretToken, newSecretToken } from './secret-tokens.js';
import type { StripeEventHandler } from './stripe-events.js';

/** The job that takes a pledge's card off its customer in Stripe once unneeded (`releaseCard`). */
export const PLEDGE_CARD_QUEUE = 'pledge.release-card';

export interface PledgeServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  /** Null without a Stripe key: then nobody can pledge. */
  readonly payments: Payments | null;
  readonly email: EmailService;
  /** Queues the release of a cancelled pledge's card, in the unit that cancels it. */
  readonly jobs: JobQueue;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's origin: Checkout sends backers back to the page, and their link leads there. */
  readonly webUrl: string;
}

export interface NewPledge extends PledgeInput {
  /** The `?ref=` the backer came with (#52), kept when a current member holds it. */
  readonly ref?: string | null;
}

/** A pledge as its backer reads it through their link. */
export interface PledgeView {
  readonly pledge: Pledge;
  readonly projectTitle: string;
  readonly currency: Currency;
  readonly reward: Reward | null;
  readonly deadline: Date;
  /** Where the campaign is (#98): live, collecting, funded, failed or cancelled. */
  readonly campaignStatus: CampaignStatus;
  /** Whether the backer can still cancel it. */
  readonly cancellable: boolean;
  /** Until when the backer can pay it after its charge failed (#98); null when they can't. */
  readonly payableUntil: Date | null;
}

function stripeOff(): InvalidState {
  return new InvalidState(
    'stripe_off',
    'Payments are off: STRIPE_SECRET_KEY is not set, so nobody can pledge.',
  );
}

/** A deadline as a backer reads it in their email: `2027-01-09 18:00 UTC`. */
function deadlineText(deadline: Date): string {
  return `${deadline.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Backers' pledges (#97). A backer pledges from the project page, without an account: Troupe makes
 * a Stripe customer for their email and opens a Checkout in setup mode for it, where they save a
 * card and pay nothing. Stripe's webhook then makes the pledge active, and the backer is emailed
 * their own link, which shows the pledge and cancels it until the deadline. Troupe never sees the
 * card: it keeps Stripe's ids, and the hash of the link.
 */
export class PledgeService {
  readonly #deps: PledgeServiceDeps;

  constructor(deps: PledgeServiceDeps) {
    this.#deps = deps;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) throw stripeOff();
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`PledgeService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  /**
   * Opens a pledge from the page a link opens, and gives back the Checkout page where the backer
   * saves their card. The pledge is pending until Stripe says how the Checkout ended; meanwhile it
   * holds its reward.
   *
   * @throws NotFound `page_not_found` for a link that opens no page
   * @throws InvalidState `campaign_not_live`, `pledges_closed` (also once the project is done),
   * `reward_gone` or `stripe_off`
   * @throws Validation `pledge_invalid`
   */
  async open(pageToken: string, input: NewPledge): Promise<{ readonly checkoutUrl: string }> {
    this.#outsideUnit('open');
    const { unitOfWork, projects, memberships, campaigns, pledges, ids, clock, logger } =
      this.#deps;
    const project = isPageToken(pageToken) ? await projects.getByPageToken(pageToken) : null;
    if (project?.pageStatus !== 'open') throw pageNotFound();
    if (project.status !== 'active') {
      throw new InvalidState('pledges_closed', 'The project is done: it takes no new pledges.');
    }
    const campaign = await campaigns.byProject(project.id);
    const now = clock.now();
    assertTakingPledges(campaign, now);
    const checked = checkPledge(campaign, input);
    const payments = this.#payments();
    if (checked.reward !== null) {
      const held = await pledges.held(campaign.id, now);
      assertRewardLeft(checked.reward, held.get(checked.reward.id) ?? 0);
    }
    const code = parseRefCode(input.ref);
    const referrer = code === null ? null : await memberships.getByRefCode(project.id, code);

    const pledgeId = ids.next();
    const metadata = { troupe_project_id: project.id, troupe_pledge_id: pledgeId };
    const customer = await payments.createCustomer({
      email: checked.email,
      metadata,
      idempotencyKey: `pledge:${pledgeId}:customer`,
    });
    const page = `${this.#deps.webUrl}/p/${pageToken}`;
    const checkout = await payments.createSetupCheckout({
      customerId: customer.id,
      currency: campaign.currency!,
      successUrl: `${page}?pledged=1`,
      cancelUrl: page,
      expiresAt: new Date(now.getTime() + PLEDGE_CHECKOUT_MS),
      metadata,
      idempotencyKey: `pledge:${pledgeId}:checkout`,
    });

    await unitOfWork.run(async () => {
      // Again under the campaign's lock: pledging may have closed, or the reward gone, meanwhile.
      const locked = await campaigns.byProject(project.id, { forUpdate: true });
      const at = clock.now();
      assertTakingPledges(locked, at);
      if (checked.reward !== null) {
        const held = await pledges.held(locked.id, at);
        assertRewardLeft(checked.reward, held.get(checked.reward.id) ?? 0);
      }
      await pledges.insert({
        id: pledgeId,
        campaignId: locked.id,
        rewardId: checked.reward?.id ?? null,
        amountCents: checked.amountCents,
        email: checked.email,
        refCode: referrer?.refCode ?? null,
        status: 'pending',
        stripeCustomerId: customer.id,
        checkoutSessionId: checkout.id,
        checkoutExpiresAt: checkout.expiresAt,
        setupIntentId: null,
        paymentMethodId: null,
        linkTokenHash: null,
        createdAt: at,
        updatedAt: at,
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
    });
    logger.info({ projectId: project.id, campaignId: campaign.id, pledgeId }, 'pledge opened');
    return { checkoutUrl: checkout.url };
  }

  /**
   * Brings a pledge in line with its Checkout, which Stripe's webhook said completed or expired:
   * active once Stripe saved the card, when the backer is emailed their link; expired when the
   * Checkout ended without one, or Stripe has no such Checkout. A card saved after its campaign was
   * cancelled is released at once (#98). It reads the Checkout from Stripe first, so it is safe to
   * run twice, in any order, and for a Checkout that is no pledge's. Closing a campaign calls it
   * for each pending pledge (#98).
   */
  async syncCheckout(sessionId: string): Promise<void> {
    this.#outsideUnit('syncCheckout');
    const { unitOfWork, pledges, payments, clock, logger } = this.#deps;
    const pledge = await pledges.byCheckoutSession(sessionId);
    if (pledge?.status !== 'pending') return;
    if (payments === null) {
      logger.warn({ pledgeId: pledge.id }, 'pledge not synced: payments are off');
      return;
    }
    const checkout = await payments.retrieveSetupCheckout(sessionId);
    await unitOfWork.run(async () => {
      const current = await pledges.byCheckoutSession(sessionId, { forUpdate: true });
      if (current?.status !== 'pending') return;
      const at = clock.now();
      if (checkout?.status === 'complete') {
        await this.#activate(current, checkout, at);
      } else if (checkout === null || checkout.status === 'expired') {
        // A Checkout Stripe doesn't have can't have saved a card.
        await pledges.update({ ...current, status: 'expired', updatedAt: at });
        logger.info({ pledgeId: current.id, known: checkout !== null }, 'pledge expired');
      }
    });
  }

  /** Makes a pending pledge active with the card its Checkout saved, and emails its backer. */
  async #activate(pledge: Pledge, checkout: SetupCheckoutState, at: Date): Promise<void> {
    const { pledges, email, logger, webUrl } = this.#deps;
    if (checkout.setupIntentId === null || checkout.paymentMethodId === null) {
      // Complete, but its SetupIntent hasn't saved the card yet: a later event will say.
      logger.warn({ pledgeId: pledge.id }, 'pledge not activated: no card saved yet');
      return;
    }
    const { campaign, project } = await this.#campaignOf(pledge);
    if (campaign.status !== 'live') {
      const saved = {
        setupIntentId: checkout.setupIntentId,
        paymentMethodId: checkout.paymentMethodId,
      };
      await this.#releaseLate(pledge, saved, campaign, project, at);
      return;
    }
    const { token, hash } = newSecretToken();
    const active: Pledge = {
      ...pledge,
      status: 'active',
      setupIntentId: checkout.setupIntentId,
      paymentMethodId: checkout.paymentMethodId,
      linkTokenHash: hash,
      activatedAt: at,
      updatedAt: at,
    };
    await pledges.update(active);
    // Only a backer who asked to be forgotten has no address left to write to (#58).
    if (pledge.email !== null) {
      const reward = campaign.rewards.find(({ id }) => id === pledge.rewardId) ?? null;
      await email.queue({
        to: pledge.email,
        template: pledgeEmail,
        // Anyone can pledge in anyone's name, so it is throttled like any public form's email.
        source: 'public_form',
        data: {
          projectTitle: project.title,
          amount: formatMoney(pledge.amountCents, campaign.currency!),
          rewardTitle: reward?.title ?? null,
          deadline: deadlineText(campaign.deadline),
          // In the fragment, which browsers never send to a server or a referrer.
          url: `${webUrl}/pledges#token=${token}`,
        },
      });
    }
    await this.#record('pledge.activated', active, campaign, project);
    logger.info({ pledgeId: pledge.id, campaignId: campaign.id }, 'pledge active');
  }

  /**
   * Releases a pending pledge whose Checkout saved a card after its campaign stopped taking
   * pledges, as when owners cancelled it meanwhile (#98): the card is taken off, and the backer
   * told that nothing was charged.
   */
  async #releaseLate(
    pledge: Pledge,
    saved: { readonly setupIntentId: string; readonly paymentMethodId: string },
    campaign: Campaign,
    project: Project,
    at: Date,
  ): Promise<void> {
    const { pledges, jobs, email, logger } = this.#deps;
    const released = releasedPledge(pledge, at, saved);
    await pledges.update(released);
    await jobs.enqueue(
      PLEDGE_CARD_QUEUE,
      { pledgeId: pledge.id },
      { key: `pledge-card:${pledge.id}` },
    );
    if (pledge.email !== null) {
      const reward = campaign.rewards.find(({ id }) => id === pledge.rewardId) ?? null;
      await email.queue({
        to: pledge.email,
        template: pledgeEndedEmail,
        source: 'public_form',
        data: {
          projectTitle: project.title,
          amount: formatMoney(pledge.amountCents, campaign.currency!),
          rewardTitle: reward?.title ?? null,
          reason: campaign.status === 'failed' ? 'goal_not_reached' : 'cancelled',
        },
      });
    }
    await this.#record('pledge.released', released, campaign, project);
    logger.info({ pledgeId: pledge.id, campaignId: campaign.id }, 'late pledge released');
  }

  /**
   * The pledge a backer's link opens.
   *
   * @throws NotFound `pledge_not_found`
   */
  async preview(token: string): Promise<PledgeView> {
    const pledge = isPledgeToken(token)
      ? await this.#deps.pledges.byLinkHash(hashSecretToken(token))
      : null;
    if (pledge === null) throw pledgeNotFound();
    return this.#view(pledge);
  }

  /**
   * Cancels the pledge a backer's link opens, until the deadline, and queues taking its card off
   * in Stripe (`releaseCard`). Cancelling it again changes nothing.
   *
   * @throws NotFound `pledge_not_found`
   * @throws InvalidState `pledge_locked` once the campaign has ended
   */
  async cancel(token: string): Promise<PledgeView> {
    if (!isPledgeToken(token)) throw pledgeNotFound();
    const { unitOfWork, pledges, jobs, clock, logger } = this.#deps;
    const hash = hashSecretToken(token);
    const { pledge, changed } = await unitOfWork.run(async () => {
      const current = await pledges.byLinkHash(hash, { forUpdate: true });
      if (current === null) throw pledgeNotFound();
      if (current.status === 'cancelled') return { pledge: current, changed: false };
      const { campaign, project } = await this.#campaignOf(current);
      const at = clock.now();
      if (!cancellable(current, campaign, at)) {
        throw new InvalidState(
          'pledge_locked',
          'The campaign has ended, so the pledge stays as it is.',
        );
      }
      const cancelled: Pledge = { ...current, status: 'cancelled', cancelledAt: at, updatedAt: at };
      await pledges.update(cancelled);
      await jobs.enqueue(
        PLEDGE_CARD_QUEUE,
        { pledgeId: cancelled.id },
        { key: `pledge-card:${cancelled.id}` },
      );
      await this.#record('pledge.cancelled', cancelled, campaign, project);
      return { pledge: cancelled, changed: true };
    });
    if (changed) logger.info({ pledgeId: pledge.id }, 'pledge cancelled');
    return this.#view(pledge);
  }

  /**
   * Erases a backer who asked (#58): each of their pledges that their own link could still cancel
   * is cancelled, its card released, and every one of them forgets the address. What the books
   * need stays: amounts, rewards, Stripe's ids and dates. In the caller's unit. Returns how many
   * pledges forgot it.
   */
  async forgetBacker(email: string): Promise<number> {
    const { pledges, jobs, clock } = this.#deps;
    const at = clock.now();
    let forgotten = 0;
    for (const { id } of await pledges.listByEmail(email)) {
      const current = await pledges.get(id, { forUpdate: true });
      if (current?.email !== email) continue;
      let kept = current;
      const { campaign, project } = await this.#campaignOf(current);
      if (cancellable(current, campaign, at)) {
        kept = { ...current, status: 'cancelled', cancelledAt: at, updatedAt: at };
        await jobs.enqueue(PLEDGE_CARD_QUEUE, { pledgeId: id }, { key: `pledge-card:${id}` });
        await this.#record('pledge.cancelled', kept, campaign, project);
      }
      await pledges.update({ ...kept, email: null });
      forgotten += 1;
    }
    return forgotten;
  }

  /**
   * Takes a pledge's card off its customer in Stripe once it is no longer needed, so that it can
   * never be charged: the pledge was cancelled, released or dropped, or it is paid (#98). Safe to
   * run twice; a pledge that may still be charged keeps its card.
   */
  async releaseCard(pledgeId: string): Promise<void> {
    this.#outsideUnit('releaseCard');
    const { pledges, payments, logger } = this.#deps;
    const pledge = await pledges.get(pledgeId);
    if (pledge === null || !cardReleasable(pledge)) return;
    if (payments === null) {
      logger.warn({ pledgeId }, 'pledge card not released: payments are off');
      return;
    }
    await payments.detachPaymentMethod(pledge.paymentMethodId!);
    logger.info({ pledgeId }, 'pledge card released');
  }

  async #campaignOf(pledge: Pledge): Promise<{ campaign: Campaign; project: Project }> {
    const campaign = await this.#deps.campaigns.get(pledge.campaignId);
    const project = campaign === null ? null : await this.#deps.projects.get(campaign.projectId);
    // A campaign with pledges is live, and its project is never deleted.
    if (campaign === null || project === null) {
      throw new Error(`The campaign of pledge ${pledge.id} is gone.`);
    }
    return { campaign, project };
  }

  async #record(
    type: 'pledge.activated' | 'pledge.cancelled' | 'pledge.released',
    pledge: Pledge,
    campaign: Campaign,
    project: Project,
  ): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: project.id,
      // Backers have no account: Troupe records what they did.
      actor: systemActor(project.createdBy),
      audience: { kind: 'members' },
      payload: {
        pledgeId: pledge.id,
        campaignId: campaign.id,
        amountCents: pledge.amountCents,
        rewardId: pledge.rewardId,
        refCode: pledge.refCode,
      },
    });
  }

  async #view(pledge: Pledge): Promise<PledgeView> {
    const { campaign, project } = await this.#campaignOf(pledge);
    const now = this.#deps.clock.now();
    return {
      pledge,
      projectTitle: project.title,
      currency: campaign.currency!,
      reward: campaign.rewards.find(({ id }) => id === pledge.rewardId) ?? null,
      deadline: campaign.deadline,
      campaignStatus: campaign.status,
      cancellable: cancellable(pledge, campaign, now),
      payableUntil: payableUntil(pledge, campaign, now),
    };
  }
}

const checkoutObject = z.looseObject({
  data: z.looseObject({
    object: z.looseObject({ id: z.string(), mode: z.string().optional() }),
  }),
});

/** What pledges do with Stripe's events: a setup-mode Checkout that completed or expired. */
export function pledgeEventHandlers(pledges: PledgeService): StripeEventHandler[] {
  return [
    {
      name: 'pledges',
      types: ['checkout.session.completed', 'checkout.session.expired'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        const session = checkoutObject.parse(event.payload).data.object;
        // Sales (#38) pay in Checkout's payment mode; pledges save a card in setup mode.
        if (session.mode !== 'setup') return;
        await pledges.syncCheckout(session.id);
      },
    },
  ];
}
