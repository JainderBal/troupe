import { z } from 'zod';
import {
  type Campaign,
  isPledgeToken,
  type Pledge,
  pledgeNotFound,
  type PledgeStatus,
} from '../domain/campaigns.js';
import {
  chargingPledge,
  closeDue,
  closedCampaign,
  droppedPledge,
  failedPledge,
  fundedCampaign,
  paidPledge,
  payCheckoutExpiresAt,
  payingPledge,
  refundableCents,
  refundDue,
  refundedPledge,
  refundReason,
  releasedPledge,
  settledCampaign,
  settleDue,
} from '../domain/collection.js';
import { InvalidState } from '../domain/errors.js';
import { systemActor } from '../domain/events.js';
import { PAYMENT_METADATA, paymentMetadata, readPaymentTag } from '../domain/ledger.js';
import { formatMoney } from '../domain/money.js';
import type { Project } from '../domain/projects.js';
import type { Clock } from '../ports/clock.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { ChargeOutcome, PaymentRecord, Payments } from '../ports/payments.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { IncomeRepository } from '../repositories/ledger.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { EmailService } from './email/email-service.js';
import {
  type PledgeEnd,
  pledgeEndedEmail,
  type PledgeNoticeEmail,
  pledgePaidEmail,
  pledgePaymentFailedEmail,
  pledgeRefundedEmail,
} from './email/pledge.js';
import type { EmailTemplate } from './email/templates.js';
import type { EventRecorder } from './events.js';
import { PLEDGE_CARD_QUEUE } from './pledges.js';
import { hashSecretToken, newSecretToken } from './secret-tokens.js';
import type { StripeEventHandler } from './stripe-events.js';

/** The job that charges one pledge (`CollectionService.charge`). */
export const CHARGE_PLEDGE_QUEUE = 'pledge.charge';
/** The job that refunds one paid pledge (`CollectionService.refund`). */
export const REFUND_PLEDGE_QUEUE = 'pledge.refund';

/** At most this many campaigns are closed, and as many settled, per sweep. */
export const SWEEP_CAMPAIGNS = 20;
/** At most this many unfinished pledges have their job started again per sweep. */
export const SWEEP_PLEDGES = 500;

/** The metadata key that names the pledge a payment-mode Checkout is for. */
const PLEDGE_ID = 'troupe_pledge_id';

/**
 * The key of a pledge's job, by the hour: the sweep starts a pledge's job again at most once an
 * hour, while one that is waiting or running is left to finish.
 */
function hourlyKey(queue: string, pledgeId: string, at: Date): string {
  return `${queue}:${pledgeId}:${at.toISOString().slice(0, 13)}`;
}

/** A time as a backer reads it in their email: `2027-01-09 18:00 UTC`. */
function timeText(at: Date): string {
  return `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why the pledges a cancelled campaign never charged ended: the team cancelled it, or its project
 * (#99); or Troupe cancelled a project that didn't ship in time, which no one ends.
 */
function cancelledEnd(campaign: Pick<Campaign, 'endedBy'>): PledgeEnd {
  return campaign.endedBy === null ? 'not_shipped' : 'cancelled';
}

/** How a payment Stripe has stands for its pledge; null while it hasn't ended. */
function outcomeOf(payment: PaymentRecord): ChargeOutcome | null {
  switch (payment.status) {
    case 'succeeded':
      return { status: 'succeeded' };
    case 'requires_payment_method':
    case 'canceled':
      return { status: 'failed', code: payment.failureCode ?? 'card_error' };
    default:
      return null;
  }
}

export interface CollectionServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  /** The ledger's record of each payment (#39): what Stripe kept as its fee, for refunds. */
  readonly incomes: IncomeRepository;
  /** Null without a Stripe key: then nothing is charged, and campaigns wait. */
  readonly payments: Payments | null;
  /** Brings a pending pledge in line with its Checkout (`PledgeService.syncCheckout`). */
  readonly checkouts: { syncCheckout(sessionId: string): Promise<void> };
  readonly email: EmailService;
  readonly jobs: JobQueue;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's origin, where a backer's link leads and Checkout sends them back to. */
  readonly webUrl: string;
}

/** What one sweep did. */
export interface CollectionSweep {
  readonly closed: number;
  readonly settled: number;
  /** Jobs started again for pledges whose charge or refund isn't finished. */
  readonly restarted: number;
  /** Campaigns that couldn't be closed or settled yet; the next sweep tries again. */
  readonly failed: number;
}

/**
 * Collecting pledges (#98). A sweep every five minutes closes each live campaign whose deadline has
 * come: under its goal it fails, and every card is let go; otherwise every active pledge is charged
 * with its saved card, one job each. A backer whose charge fails is emailed a new link to pay
 * through Checkout within a week. The campaign is funded once what it collected reaches its goal;
 * when the week is over the sweep settles it: unpaid pledges are dropped, and a campaign still short
 * of its goal fails after all, its paid pledges refunded, less Stripe's fee. A campaign cancelled
 * with its project (#99) settles at once the same way: nothing more is charged, and every paid
 * pledge is refunded. Every Stripe call is made outside a unit, with an idempotency key, and its
 * answer written in one.
 */
export class CollectionService {
  readonly #deps: CollectionServiceDeps;

  constructor(deps: CollectionServiceDeps) {
    this.#deps = deps;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) {
      throw new InvalidState(
        'stripe_off',
        'Payments are off: STRIPE_SECRET_KEY is not set, so no pledge can be charged.',
      );
    }
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`CollectionService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  /**
   * Closes the campaigns whose deadline has come and settles those whose week to pay is over, each
   * on its own: one that fails is logged and left for the next sweep. Then starts again the job of
   * every pledge whose charge or refund isn't finished, at most once an hour each, so that a job
   * that gave up, as when Stripe was down for long, runs again.
   */
  async sweep(): Promise<CollectionSweep> {
    this.#outsideUnit('sweep');
    const { campaigns, pledges, jobs, clock, logger } = this.#deps;
    const now = clock.now();
    let failed = 0;
    const run = async (
      ids: readonly string[],
      step: (campaignId: string) => Promise<void>,
      what: string,
    ): Promise<number> => {
      let done = 0;
      for (const campaignId of ids) {
        try {
          await step(campaignId);
          done += 1;
        } catch (error) {
          failed += 1;
          logger.warn({ campaignId, err: errorText(error) }, `campaign not ${what} yet`);
        }
      }
      return done;
    };
    const closed = await run(
      await campaigns.closeDue(now, SWEEP_CAMPAIGNS),
      (id) => this.close(id),
      'closed',
    );
    const settled = await run(
      await campaigns.settleDue(now, SWEEP_CAMPAIGNS),
      (id) => this.settle(id),
      'settled',
    );
    let restarted = 0;
    for (const { pledgeId, work } of await pledges.unfinished(SWEEP_PLEDGES)) {
      const queue = work === 'charge' ? CHARGE_PLEDGE_QUEUE : REFUND_PLEDGE_QUEUE;
      const key = hourlyKey(queue, pledgeId, now);
      if ((await jobs.enqueue(queue, { pledgeId }, { key })) !== null) restarted += 1;
    }
    const swept = { closed, settled, restarted, failed };
    if (closed + settled + restarted + failed > 0) logger.info(swept, 'campaigns swept');
    return swept;
  }

  /**
   * Closes a live campaign whose deadline has come. Its pending pledges are settled with Stripe
   * first, expiring any Checkout still open, so that every card saved by the deadline counts.
   * Then, in one unit: under its goal the campaign has failed, and every active pledge is
   * released, its card taken off and its backer emailed; at or over it, the campaign collects,
   * and each active pledge is queued to be charged. Safe to run twice.
   *
   * @throws while a pending pledge's Checkout hasn't ended in Stripe, so that it runs again
   */
  async close(campaignId: string): Promise<void> {
    this.#outsideUnit('close');
    const { unitOfWork, campaigns, pledges, checkouts, jobs, clock, logger } = this.#deps;
    const campaign = await campaigns.get(campaignId);
    if (campaign === null || !closeDue(campaign, clock.now())) return;
    const payments = this.#payments();
    for (const pending of await pledges.listByStatus(campaignId, ['pending'])) {
      // The page stopped taking cards by the deadline, though Stripe may not have said so yet.
      await payments.expireCheckoutSession(pending.checkoutSessionId);
      await checkouts.syncCheckout(pending.checkoutSessionId);
    }
    const outcome = await unitOfWork.run(async () => {
      const current = await campaigns.get(campaignId, { forUpdate: true });
      const at = clock.now();
      if (current === null || !closeDue(current, at)) return null;
      const pending = await pledges.listByStatus(campaignId, ['pending']);
      if (pending.length > 0) {
        throw new Error(
          `Campaign ${campaignId} has ${pending.length} pending pledges whose Checkout Stripe hasn't settled.`,
        );
      }
      const active = await pledges.listByStatus(campaignId, ['active']);
      const activeCents = active.reduce((sum, pledge) => sum + pledge.amountCents, 0);
      const closed = closedCampaign(current, activeCents, at);
      await campaigns.update(closed);
      const project = await this.#project(closed);
      if (closed.status === 'failed') {
        await this.releaseActive(closed, 'goal_not_reached', at);
        await this.#recordCampaign('campaign.failed', closed, project, {
          reason: 'goal_not_reached',
          pledgedCents: activeCents,
        });
      } else {
        for (const pledge of active) {
          const key = hourlyKey(CHARGE_PLEDGE_QUEUE, pledge.id, at);
          await jobs.enqueue(CHARGE_PLEDGE_QUEUE, { pledgeId: pledge.id }, { key });
        }
      }
      return { status: closed.status, pledges: active.length, pledgedCents: activeCents };
    });
    if (outcome !== null) {
      logger.info(
        { campaignId, ...outcome },
        outcome.status === 'failed' ? 'campaign failed at its deadline' : 'campaign collecting',
      );
    }
  }

  /**
   * Charges an active pledge with its saved card, while its campaign collects. The payment is made
   * first, and kept on the pledge under its lock before it is confirmed: a payment charges at most
   * once, so the pledge does too, however often this runs and alongside itself. How it ended is
   * then written in a unit. A pledge whose payment is waiting on its bank is confirmed again, which
   * only reads how it stands.
   */
  async charge(pledgeId: string): Promise<void> {
    this.#outsideUnit('charge');
    const { unitOfWork, campaigns, pledges, clock } = this.#deps;
    const pledge = await pledges.get(pledgeId);
    if (pledge?.status !== 'active' && pledge?.status !== 'charging') return;
    const campaign = await campaigns.get(pledge.campaignId);
    if (campaign?.status !== 'collecting' && campaign?.status !== 'funded') return;
    const payments = this.#payments();
    let paymentIntentId = pledge.paymentIntentId;
    if (pledge.status === 'active') {
      const project = await this.#project(campaign);
      const made = await payments.createOffSessionPayment({
        customerId: pledge.stripeCustomerId,
        // An active pledge has its card: the table checks it.
        paymentMethodId: pledge.paymentMethodId!,
        amountCents: pledge.amountCents,
        currency: campaign.currency!,
        description: `Your pledge to ${project.title}`,
        metadata: this.#tag(pledge, campaign),
        idempotencyKey: `pledge:${pledge.id}:payment`,
      });
      paymentIntentId = await unitOfWork.run(async () => {
        const current = await pledges.get(pledgeId, { forUpdate: true });
        if (current?.status === 'active') {
          await pledges.update(chargingPledge(current, made.id, clock.now()));
          return made.id;
        }
        // Another run got there first: confirm the payment it kept.
        return current?.status === 'charging' ? current.paymentIntentId : null;
      });
    }
    if (paymentIntentId === null) return;
    const outcome = await payments.confirmOffSessionPayment(
      paymentIntentId,
      `pledge:${pledge.id}:confirm`,
    );
    await this.#applyCharge(pledgeId, paymentIntentId, outcome);
  }

  /**
   * Writes how a pledge's charge ended, while the pledge is still charging with that payment:
   * paid, which can fund the campaign, or failed, when the backer is emailed a new link to pay,
   * unless the project was cancelled meanwhile (#99): then the pledge is let go. A charge still
   * waiting on its bank changes nothing.
   */
  async #applyCharge(
    pledgeId: string,
    paymentIntentId: string,
    outcome: ChargeOutcome,
  ): Promise<void> {
    const { unitOfWork, pledges, clock, logger } = this.#deps;
    if (outcome.status === 'processing') {
      logger.info({ pledgeId }, 'pledge charge waiting on the bank');
      return;
    }
    const status = await unitOfWork.run(async () => {
      const locked = await this.#lock(pledgeId);
      if (locked === null) return null;
      const { campaign, pledge } = locked;
      if (pledge.status !== 'charging' || pledge.paymentIntentId !== paymentIntentId) return null;
      const at = clock.now();
      const project = await this.#project(campaign);
      if (outcome.status === 'succeeded') {
        await this.#paid(paidPledge(pledge, paymentIntentId, at), campaign, project, at);
        return 'paid';
      }
      if (campaign.status === 'cancelled') {
        await this.#end(releasedPledge(pledge, at), campaign, project, cancelledEnd(campaign));
        return 'released';
      }
      const { token, hash } = newSecretToken();
      const failed = failedPledge(pledge, outcome.code, hash, at);
      await pledges.update(failed);
      await this.#email(failed, campaign, project, pledgePaymentFailedEmail, {
        // The week is set once the campaign collects, and only a collecting campaign charges.
        payBy: timeText(campaign.collectUntil!),
        url: `${this.#deps.webUrl}/pledges#token=${token}`,
      });
      await this.#recordPledge('pledge.payment_failed', failed, campaign, project, {
        reason: failed.chargeFailure,
      });
      return 'payment_failed';
    });
    if (status !== null) {
      const what = {
        paid: 'pledge paid',
        released: 'pledge released',
        payment_failed: 'pledge charge failed',
      };
      logger.info({ pledgeId, status }, what[status]);
    }
  }

  /**
   * Cancels the payment of a pledge that was charging when its project was cancelled (#99), so
   * that it never charges, and lets the pledge go. A payment that charged first is paid, and then
   * refunded; one still waiting on its bank is left for the bank to finish.
   */
  async #cancelCharge(pledge: Pledge): Promise<void> {
    // A charging pledge has its payment: the table checks it.
    const paymentIntentId = pledge.paymentIntentId!;
    const status = await this.#payments().cancelPayment(
      paymentIntentId,
      `pledge:${pledge.id}:cancel`,
    );
    if (status === 'succeeded') {
      await this.#applyCharge(pledge.id, paymentIntentId, { status: 'succeeded' });
    } else if (status === 'canceled' || status === null) {
      await this.#applyCharge(pledge.id, paymentIntentId, { status: 'failed', code: 'canceled' });
    } else {
      this.#deps.logger.info({ pledgeId: pledge.id, status }, 'pledge charge waiting on the bank');
    }
  }

  /**
   * The pledge and its campaign, both locked: the campaign first, as everything that changes both
   * locks them.
   */
  async #lock(pledgeId: string): Promise<{ campaign: Campaign; pledge: Pledge } | null> {
    const { campaigns, pledges } = this.#deps;
    const unlocked = await pledges.get(pledgeId);
    if (unlocked === null) return null;
    const campaign = await campaigns.get(unlocked.campaignId, { forUpdate: true });
    const pledge = await pledges.get(pledgeId, { forUpdate: true });
    return campaign === null || pledge === null ? null : { campaign, pledge };
  }

  /**
   * Keeps a pledge that was just paid, queues taking its card off, now unneeded, and funds the
   * campaign if what it collected reaches its goal. A payment that ended after its project was
   * cancelled (#99) is queued to be refunded. In the caller's unit, with the campaign locked.
   */
  async #paid(pledge: Pledge, campaign: Campaign, project: Project, at: Date): Promise<void> {
    const { pledges, jobs } = this.#deps;
    await pledges.update(pledge);
    await jobs.enqueue(
      PLEDGE_CARD_QUEUE,
      { pledgeId: pledge.id },
      { key: `pledge-card:${pledge.id}` },
    );
    await this.#email(pledge, campaign, project, pledgePaidEmail, {});
    await this.#recordPledge('pledge.paid', pledge, campaign, project, {});
    if (refundDue(pledge, campaign)) {
      const key = hourlyKey(REFUND_PLEDGE_QUEUE, pledge.id, at);
      await jobs.enqueue(REFUND_PLEDGE_QUEUE, { pledgeId: pledge.id }, { key });
      return;
    }
    const totals = await pledges.totals(campaign.id);
    const funded = fundedCampaign(campaign, totals.collected.pledgedCents, at);
    if (funded !== null) {
      await this.#deps.campaigns.update(funded);
      await this.#recordCampaign('campaign.funded', funded, project, {
        collectedCents: totals.collected.pledgedCents,
      });
      this.#deps.logger.info({ campaignId: campaign.id }, 'campaign funded');
    }
  }

  /**
   * Brings a pledge in line with a payment Stripe's webhook said succeeded or failed: the payment
   * that charges it, or one its backer made through Checkout after its charge failed. It reads the
   * payment from Stripe first, so it is safe to run twice, in any order, and for payments that are
   * no pledge's.
   */
  async syncPayment(paymentIntentId: string): Promise<void> {
    this.#outsideUnit('syncPayment');
    const { pledges, payments, logger } = this.#deps;
    if (payments === null) return;
    const payment = await payments.retrievePayment(paymentIntentId);
    if (payment === null) return;
    const reading = readPaymentTag(payment.metadata);
    if (!reading.ok || reading.tag.kind !== 'pledge' || reading.tag.originId === null) return;
    const pledge = await pledges.get(reading.tag.originId);
    if (pledge === null) {
      logger.warn({ paymentIntentId }, 'payment names no pledge');
      return;
    }
    if (pledge.status === 'charging' && pledge.paymentIntentId === payment.id) {
      const outcome = outcomeOf(payment);
      if (outcome !== null) await this.#applyCharge(pledge.id, payment.id, outcome);
      return;
    }
    if (payment.status === 'succeeded') await this.#applyPayment(pledge.id, payment.id);
  }

  /**
   * Brings a pledge in line with a payment-mode Checkout Stripe's webhook said completed: once
   * paid, the pledge is. Checkouts that are no pledge's, such as sales' (#38), are left alone.
   */
  async syncPayCheckout(sessionId: string): Promise<void> {
    this.#outsideUnit('syncPayCheckout');
    const { payments } = this.#deps;
    if (payments === null) return;
    const checkout = await payments.retrievePaymentCheckout(sessionId);
    const pledgeId = checkout?.metadata[PLEDGE_ID];
    if (pledgeId === undefined || checkout?.paymentStatus !== 'paid') return;
    if (checkout.paymentIntentId === null) return;
    await this.#applyPayment(pledgeId, checkout.paymentIntentId);
  }

  /** A failed pledge its backer paid through Checkout is paid. */
  async #applyPayment(pledgeId: string, paymentIntentId: string): Promise<void> {
    const { unitOfWork, clock, logger } = this.#deps;
    const status = await unitOfWork.run(async () => {
      const locked = await this.#lock(pledgeId);
      if (locked === null) return null;
      const { campaign, pledge } = locked;
      if (pledge.status !== 'payment_failed') {
        if (pledge.paymentIntentId !== paymentIntentId) {
          // Each Checkout before the last is expired first, and the last ends with the week.
          logger.error(
            { pledgeId, paymentIntentId, status: pledge.status },
            'pledge paid by a payment it no longer takes: refund it by hand',
          );
        }
        return null;
      }
      const at = clock.now();
      await this.#paid(
        paidPledge(pledge, paymentIntentId, at),
        campaign,
        await this.#project(campaign),
        at,
      );
      return 'paid';
    });
    if (status !== null) logger.info({ pledgeId }, 'pledge paid through Checkout');
  }

  /**
   * Opens a Checkout where a backer pays the pledge their link opens, after its charge failed,
   * until the end of the week. Each request reserves an attempt and expires the Checkout before,
   * so that only the newest takes payment, and a backer can't pay twice.
   *
   * @throws NotFound `pledge_not_found`
   * @throws InvalidState `pledge_paid`, `pledge_not_payable`, `payment_window_closed`,
   *   `pledge_changed` when another request opened a newer Checkout meanwhile, or `stripe_off`
   */
  async pay(token: string): Promise<{ readonly checkoutUrl: string }> {
    this.#outsideUnit('pay');
    if (!isPledgeToken(token)) throw pledgeNotFound();
    const { unitOfWork, campaigns, pledges, clock, logger, webUrl } = this.#deps;
    const hash = hashSecretToken(token);
    const found = await pledges.byLinkHash(hash);
    if (found === null) throw pledgeNotFound();
    const payments = this.#payments();
    const { pledge, campaign, expiresAt } = await unitOfWork.run(async () => {
      const current = await pledges.get(found.id, { forUpdate: true });
      if (current?.linkTokenHash !== hash) throw pledgeNotFound();
      const of = await campaigns.get(current.campaignId);
      if (of === null) throw pledgeNotFound();
      const at = clock.now();
      const until = payCheckoutExpiresAt(current, of, at);
      const reserved: Pledge = { ...current, payAttempts: current.payAttempts + 1, updatedAt: at };
      await pledges.update(reserved);
      return { pledge: reserved, campaign: of, expiresAt: until };
    });
    if (pledge.payCheckoutSessionId !== null) {
      const ended = await payments.expireCheckoutSession(pledge.payCheckoutSessionId);
      if (ended === 'complete') {
        await this.syncPayCheckout(pledge.payCheckoutSessionId);
        throw new InvalidState('pledge_paid', 'This pledge is paid. Thank you!');
      }
    }
    const project = await this.#project(campaign);
    const checkout = await payments.createPaymentCheckout({
      customerId: pledge.stripeCustomerId,
      amountCents: pledge.amountCents,
      currency: campaign.currency!,
      description: `Your pledge to ${project.title}`,
      // The backer's token stays out of every URL Stripe keeps: the web app holds it.
      successUrl: `${webUrl}/pledges?paid=1`,
      cancelUrl: `${webUrl}/pledges`,
      expiresAt,
      metadata: { [PAYMENT_METADATA.projectId]: project.id, [PLEDGE_ID]: pledge.id },
      paymentMetadata: this.#tag(pledge, campaign),
      idempotencyKey: `pledge:${pledge.id}:pay:${pledge.payAttempts}`,
    });
    const kept = await unitOfWork.run(async () => {
      const current = await pledges.get(pledge.id, { forUpdate: true });
      if (current?.status !== 'payment_failed' || current.payAttempts !== pledge.payAttempts) {
        return current?.status ?? null;
      }
      await pledges.update(payingPledge(current, checkout, clock.now()));
      return 'kept';
    });
    if (kept !== 'kept') {
      await payments.expireCheckoutSession(checkout.id);
      if (kept === 'paid') throw new InvalidState('pledge_paid', 'This pledge is paid. Thank you!');
      throw new InvalidState(
        'pledge_changed',
        'This pledge changed meanwhile: open your link again.',
      );
    }
    logger.info({ pledgeId: pledge.id, attempt: pledge.payAttempts }, 'pledge payment opened');
    return { checkoutUrl: checkout.url };
  }

  /**
   * Settles a campaign once its week to pay is over, or at once when its project was cancelled
   * (#99). Payments still under way end first: a Checkout open to pay is expired, one paid
   * counts, and a pledge never charged, as when Stripe was down, is charged now; once the project
   * is cancelled, nothing more is charged, and a payment not yet confirmed is cancelled instead.
   * Then, in one unit: unpaid pledges are dropped, their cards taken off; a campaign that
   * collected its goal is funded, and one that didn't has failed, each of its paid pledges queued
   * to be refunded, as are a cancelled one's, whose pledges never charged are let go. Safe to run
   * twice.
   *
   * @throws while a charge is still waiting on its bank, so that it runs again
   */
  async settle(campaignId: string): Promise<void> {
    this.#outsideUnit('settle');
    const { unitOfWork, campaigns, pledges, jobs, clock, logger } = this.#deps;
    const campaign = await campaigns.get(campaignId);
    if (campaign === null || !settleDue(campaign, clock.now())) return;
    const payments = this.#payments();
    for (const pledge of await pledges.listByStatus(campaignId, ['payment_failed'])) {
      if (pledge.payCheckoutSessionId === null) continue;
      const ended = await payments.expireCheckoutSession(pledge.payCheckoutSessionId);
      if (ended === 'complete') await this.syncPayCheckout(pledge.payCheckoutSessionId);
    }
    const cancelled = campaign.status === 'cancelled';
    for (const pledge of await pledges.listByStatus(campaignId, ['active', 'charging'])) {
      if (!cancelled) await this.charge(pledge.id);
      else if (pledge.status === 'charging') await this.#cancelCharge(pledge);
    }
    const outcome = await unitOfWork.run(async () => {
      const current = await campaigns.get(campaignId, { forUpdate: true });
      const at = clock.now();
      if (current === null || !settleDue(current, at)) return null;
      const unended: PledgeStatus[] =
        current.status === 'cancelled' ? ['charging'] : ['active', 'charging'];
      const charging = await pledges.listByStatus(campaignId, unended);
      if (charging.length > 0) {
        throw new Error(
          `Campaign ${campaignId} has ${charging.length} pledges whose charge hasn't ended.`,
        );
      }
      const totals = await pledges.totals(campaignId);
      const settled = settledCampaign(current, totals.collected.pledgedCents, at);
      await campaigns.update(settled);
      const project = await this.#project(settled);
      const reason = settled.status === 'cancelled' ? cancelledEnd(settled) : 'not_paid';
      const unpaid = await pledges.listByStatus(campaignId, ['payment_failed']);
      for (const pledge of unpaid) {
        await this.#end(droppedPledge(pledge, at), settled, project, reason);
      }
      const released =
        settled.status === 'cancelled' ? await this.releaseActive(settled, reason, at) : 0;
      if (settled.status === 'failed' || settled.status === 'cancelled') {
        const paid = await pledges.listByStatus(campaignId, ['paid']);
        for (const pledge of paid) {
          const key = hourlyKey(REFUND_PLEDGE_QUEUE, pledge.id, at);
          await jobs.enqueue(REFUND_PLEDGE_QUEUE, { pledgeId: pledge.id }, { key });
        }
      }
      if (settled.status === 'failed') {
        await this.#recordCampaign('campaign.failed', settled, project, {
          reason: 'not_collected',
          collectedCents: totals.collected.pledgedCents,
        });
      } else if (current.status === 'collecting') {
        await this.#recordCampaign('campaign.funded', settled, project, {
          collectedCents: totals.collected.pledgedCents,
        });
      }
      return { status: settled.status, dropped: unpaid.length, released };
    });
    if (outcome !== null) logger.info({ campaignId, ...outcome }, 'campaign settled');
  }

  /**
   * Refunds a paid pledge whose campaign failed after collecting, or was cancelled with its project
   * (#99): what the backer paid, less the share of it Stripe kept as its fee, less anything already
   * given back. Troupe never pays Stripe's fees. The fee comes from the ledger's record of the
   * payment (#39), so the refund waits until the ledger has it. Safe to run twice: the refund's key
   * names its amount, and Stripe never gives back more than is left of a payment.
   *
   * @throws while the ledger hasn't recorded the payment's fee, so that it runs again
   */
  async refund(pledgeId: string): Promise<void> {
    this.#outsideUnit('refund');
    const { unitOfWork, campaigns, pledges, incomes, clock, logger } = this.#deps;
    const pledge = await pledges.get(pledgeId);
    if (pledge === null) return;
    const campaign = await campaigns.get(pledge.campaignId);
    if (campaign === null || !refundDue(pledge, campaign)) return;
    // A paid pledge has its payment: the table checks it.
    const paymentIntentId = pledge.paymentIntentId!;
    const income = await incomes.byPaymentIntent(paymentIntentId);
    if (income === null || income.settlement === null) {
      throw new Error(`Pledge ${pledgeId} waits for the ledger to record what Stripe kept of it.`);
    }
    if (income.disputeStatus !== null) {
      // The backer's bank settles a disputed payment; Stripe refunds none of it meanwhile.
      logger.warn({ pledgeId }, 'pledge not refunded: its payment is disputed');
      return;
    }
    const amountCents = refundableCents({
      amountCents: income.amountCents,
      refundedCents: income.refundedCents,
      grossCents: income.settlement.grossCents,
      feeCents: income.settlement.feeCents,
    });
    const refund =
      amountCents === 0
        ? { id: null, amountCents: income.refundedCents }
        : await this.#payments().refundPayment({
            paymentIntentId,
            amountCents,
            metadata: { [PAYMENT_METADATA.projectId]: campaign.projectId, [PLEDGE_ID]: pledgeId },
            idempotencyKey: `pledge:${pledgeId}:refund:${amountCents}`,
          });
    const refunded = await unitOfWork.run(async () => {
      const current = await pledges.get(pledgeId, { forUpdate: true });
      if (current?.status !== 'paid') return null;
      const done = refundedPledge(current, refund, clock.now());
      await pledges.update(done);
      const project = await this.#project(campaign);
      const reason = refundReason(campaign);
      await this.#email(done, campaign, project, pledgeRefundedEmail, {
        reason,
        refunded: formatMoney(refund.amountCents, income.currency),
        fee: formatMoney(Math.max(0, income.amountCents - refund.amountCents), income.currency),
      });
      await this.#recordPledge('pledge.refunded', done, campaign, project, {
        refundedCents: refund.amountCents,
        reason,
      });
      return done;
    });
    if (refunded !== null) {
      logger.info({ pledgeId, refundedCents: refund.amountCents }, 'pledge refunded');
    }
  }

  /**
   * Releases every active pledge of a campaign that ended without charging them, at its deadline,
   * because its owners cancelled it, or with its project (#99): each card is queued to be taken
   * off, and each backer told nothing was charged. In the caller's unit, with the campaign locked.
   * Returns how many.
   */
  async releaseActive(campaign: Campaign, reason: PledgeEnd, at: Date): Promise<number> {
    const active = await this.#deps.pledges.listByStatus(campaign.id, ['active']);
    const project = await this.#project(campaign);
    for (const pledge of active)
      await this.#end(releasedPledge(pledge, at), campaign, project, reason);
    return active.length;
  }

  /**
   * Keeps a pledge that ended without a charge, queues taking its card off, and tells its backer.
   * In the caller's unit.
   */
  async #end(
    pledge: Pledge,
    campaign: Campaign,
    project: Project,
    reason: PledgeEnd,
  ): Promise<void> {
    const { pledges, jobs } = this.#deps;
    await pledges.update(pledge);
    await jobs.enqueue(
      PLEDGE_CARD_QUEUE,
      { pledgeId: pledge.id },
      { key: `pledge-card:${pledge.id}` },
    );
    await this.#email(pledge, campaign, project, pledgeEndedEmail, { reason });
    await this.#recordPledge(
      pledge.status === 'dropped' ? 'pledge.dropped' : 'pledge.released',
      pledge,
      campaign,
      project,
      { reason },
    );
  }

  /** The tag on a pledge's payments, which says whose income it is (#39). */
  #tag(pledge: Pledge, campaign: Campaign): Record<string, string> {
    return paymentMetadata({
      projectId: campaign.projectId,
      kind: 'pledge',
      // A launched campaign has its source: launching fills it in.
      sourceKey: campaign.sourceKey!,
      originId: pledge.id,
      refCode: pledge.refCode,
    });
  }

  async #project(campaign: Campaign): Promise<Project> {
    const project = await this.#deps.projects.get(campaign.projectId);
    // A launched campaign's project is never deleted.
    if (project === null) throw new Error(`The project of campaign ${campaign.id} is gone.`);
    return project;
  }

  /**
   * Emails a pledge's backer, in the caller's unit; nobody, once they asked to be forgotten (#58).
   */
  async #email<T extends PledgeNoticeEmail>(
    pledge: Pledge,
    campaign: Campaign,
    project: Project,
    template: EmailTemplate<T>,
    data: Omit<T, keyof PledgeNoticeEmail>,
  ): Promise<void> {
    if (pledge.email === null) return;
    const reward = campaign.rewards.find(({ id }) => id === pledge.rewardId) ?? null;
    const notice: PledgeNoticeEmail = {
      projectTitle: project.title,
      amount: formatMoney(pledge.amountCents, campaign.currency!),
      rewardTitle: reward?.title ?? null,
    };
    await this.#deps.email.queue({
      to: pledge.email,
      template,
      // Anyone can pledge in anyone's name, so it is throttled like any public form's email.
      source: 'public_form',
      data: { ...notice, ...data } as T,
    });
  }

  async #recordPledge(
    type:
      | 'pledge.paid'
      | 'pledge.payment_failed'
      | 'pledge.released'
      | 'pledge.dropped'
      | 'pledge.refunded',
    pledge: Pledge,
    campaign: Campaign,
    project: Project,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: project.id,
      // Troupe charged, refunded or let it go, on no member's behalf.
      actor: systemActor(project.createdBy),
      audience: { kind: 'members' },
      payload: {
        pledgeId: pledge.id,
        campaignId: campaign.id,
        amountCents: pledge.amountCents,
        rewardId: pledge.rewardId,
        refCode: pledge.refCode,
        ...extra,
      },
    });
  }

  async #recordCampaign(
    type: 'campaign.funded' | 'campaign.failed',
    campaign: Campaign,
    project: Project,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: project.id,
      actor: systemActor(project.createdBy),
      audience: { kind: 'members' },
      payload: {
        campaignId: campaign.id,
        version: campaign.version,
        goalCents: campaign.goalCents,
        currency: campaign.currency,
        ...extra,
      },
    });
  }
}

const paymentObject = z.looseObject({
  data: z.looseObject({ object: z.looseObject({ id: z.string() }) }),
});

const checkoutObject = z.looseObject({
  data: z.looseObject({
    object: z.looseObject({ id: z.string(), mode: z.string().optional() }),
  }),
});

/**
 * What collecting pledges does with Stripe's events: a payment that succeeded or failed, and a
 * payment-mode Checkout that completed. The ledger records the money itself (#39).
 */
export function collectionEventHandlers(collection: CollectionService): StripeEventHandler[] {
  return [
    {
      name: 'collection.payments',
      types: ['payment_intent.succeeded', 'payment_intent.payment_failed'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        await collection.syncPayment(paymentObject.parse(event.payload).data.object.id);
      },
    },
    {
      name: 'collection.checkouts',
      types: ['checkout.session.completed'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        const session = checkoutObject.parse(event.payload).data.object;
        // Pledges save a card in setup mode (#97); paying after a failed charge is payment mode.
        if (session.mode !== 'payment') return;
        await collection.syncPayCheckout(session.id);
      },
    },
  ];
}
