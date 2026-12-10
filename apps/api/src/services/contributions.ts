import { refundableCents } from '../domain/collection.js';
import {
  allPaid,
  assertPayable,
  cancelledContribution,
  checkoutExpiresAt,
  checkoutReusable,
  type Contribution,
  CONTRIBUTION_METADATA,
  type ContributionStatus,
  contributionNotFound,
  contributionsOf,
  openedContribution,
  paidContribution,
  reminderDue,
  remindedContribution,
  reservedContribution,
  settledContribution,
} from '../domain/contributions.js';
import type { CostChangeCause } from '../domain/cost-changes.js';
import { type Cost, fundedCost, fundingCost, refundingCost } from '../domain/costs.js';
import { z } from 'zod';
import { InvalidState } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import { entryDraftsFor } from '../domain/ledger.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { localTime } from '../domain/timezones.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Payments } from '../ports/payments.js';
import type { ContributionRepository } from '../repositories/contributions.js';
import type { CostRepository } from '../repositories/costs.js';
import type { LedgerRepository } from '../repositories/ledger.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertWebActor } from './authz.js';
import type { CostHistory } from './cost-history.js';
import type { EventRecorder } from './events.js';
import type { StripeEventHandler } from './stripe-events.js';

/** Asks for an approved cost's shares (#43). */
export const FUND_COST_QUEUE = 'cost.fund';
/** Records a share's payment in the ledger once Stripe settled it, and refunds one paid twice. */
export const SETTLE_CONTRIBUTION_QUEUE = 'contribution.settle';
/** Expires the Checkout of a share no longer asked for. */
export const EXPIRE_CONTRIBUTION_CHECKOUT_QUEUE = 'contribution.expire-checkout';
/** Sends a funded cost's money to its buyer (#44). */
export const RELEASE_COST_QUEUE = 'cost.release';
/** Gives back a paid share of a cost that ended before its money was released (#44). */
export const REFUND_CONTRIBUTION_QUEUE = 'contribution.refund';

/** How long an approved cost waits for its job before the sweep asks for its shares itself. */
const FUND_GRACE_MS = 10 * 60_000;
/** The most the sweep reads at once. */
const SWEEP_LIMIT = 500;

/** A member's share, as the cost it is for and that cost's project show it. */
export interface ContributionView {
  readonly contribution: Contribution;
  readonly cost: Pick<Cost, 'id' | 'purpose' | 'deadline' | 'status' | 'buyerId'>;
  readonly project: { readonly id: string; readonly title: string };
}

export interface ContributionsInput {
  readonly status?: ContributionStatus;
  readonly limit?: number;
  readonly cursor?: string;
}

/** A Checkout where a member pays their share. Its page is never kept, only handed out. */
export interface ContributionCheckout {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface ContributionServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly costs: CostRepository;
  readonly contributions: ContributionRepository;
  readonly projects: Pick<ProjectRepository, 'get' | 'getForUpdate' | 'getMany'>;
  readonly ledger: Pick<LedgerRepository, 'append'>;
  /** Null when Stripe is off. */
  readonly payments: Payments | null;
  readonly jobs: JobQueue;
  /** Each cost's history (#44). */
  readonly history: CostHistory;
  readonly ids: IdGenerator;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app, where a member lands after paying. */
  readonly webUrl: string;
}

/**
 * Collects each member's share of an approved cost (#43): asks for them, opens a Checkout when a
 * member pays theirs, records the payment from Stripe's webhook and in the ledger, refunds a
 * payment the share didn't need, and reminds members daily until the deadline. Stripe is never
 * called inside a unit of work.
 */
export class ContributionService {
  readonly #deps: ContributionServiceDeps;

  constructor(deps: ContributionServiceDeps) {
    this.#deps = deps;
  }

  /** The member's own shares, newest first, a page at a time. */
  async list(actor: Actor, input: ContributionsInput = {}): Promise<Page<ContributionView>> {
    assertWebActor(actor);
    const { contributions } = this.#deps;
    const page = pageRequest(input);
    const rows = await contributions.ofUser(actor.userId, {
      status: input.status ?? null,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    return { ...listed, items: await this.#views(listed.items) };
  }

  /**
   * Asks for an approved cost's shares: one contribution per share above zero but its buyer's.
   * With nobody else owing anything, the cost is funded at once. Runs once per cost: a cost no
   * longer approved is left as it is.
   */
  async fund(projectId: string, costId: string): Promise<void> {
    const { unitOfWork, costs, contributions, projects, history, ids, events, clock, logger } =
      this.#deps;
    const outcome = await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(projectId);
      const cost = await costs.get(projectId, costId, { forUpdate: true });
      if (project === null || cost?.status !== 'approved') return null;
      const at = clock.now();
      const asked = contributionsOf(cost, () => ids.next(), at);
      for (const contribution of asked) await contributions.insert(contribution);
      const actor = systemActor(project.createdBy);
      if (asked.length === 0) {
        await this.#funded(cost, fundedCost(cost, at), actor, 'nothing_owed');
        return 'funded';
      }
      const funding = fundingCost(cost, at);
      await costs.update(funding);
      await history.record(cost, funding, { rule: 'shares_asked' }, { shares: asked.length });
      await events.record({
        type: 'cost.funding',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { costId, version: cost.version, contributions: asked.length },
      });
      for (const contribution of asked) {
        await events.record({
          type: 'contribution.requested',
          projectId,
          actor,
          audience: { kind: 'users', userIds: [contribution.userId] },
          payload: askedPayload(contribution, cost, project.timezone),
        });
      }
      return 'funding';
    });
    if (outcome !== null) logger.info({ projectId, costId, status: outcome }, 'cost shares asked');
  }

  /**
   * A Checkout where the member pays their share: the one already open, read afresh from Stripe,
   * while it stays open long enough; otherwise a new one, which expires the one before, so that
   * only one takes payment at a time.
   *
   * @throws NotFound `contribution_not_found`, for anyone else's share too
   * @throws InvalidState `contribution_paid`, `contribution_processing` while Stripe confirms a
   *   payment made, `contribution_closed`, `cost_deadline_passed`, `contribution_changed` when
   *   another request opened a Checkout meanwhile, or `stripe_off`
   */
  async checkout(actor: Actor, contributionId: string): Promise<ContributionCheckout> {
    assertWebActor(actor);
    this.#outsideUnit('checkout');
    const { unitOfWork, contributions, costs, clock, logger, webUrl } = this.#deps;
    const found = await contributions.get(contributionId);
    if (found?.userId !== actor.userId) throw contributionNotFound();
    const cost = await costs.get(found.projectId, found.costId);
    if (cost === null) throw contributionNotFound();
    assertPayable(found, cost, clock.now());
    const payments = this.#payments();
    if (found.checkoutSessionId !== null && checkoutReusable(found, clock.now())) {
      const open = await payments.retrievePaymentCheckout(found.checkoutSessionId);
      if (open?.status === 'open' && open.url !== null) {
        return { url: open.url, expiresAt: open.expiresAt };
      }
      if (open?.status === 'complete') await this.#completed(contributionId, open.id);
    }
    const reserved = await unitOfWork.run(async () => {
      const current = await contributions.get(contributionId, { forUpdate: true });
      if (current === null) throw contributionNotFound();
      assertPayable(current, cost, clock.now());
      const next = reservedContribution(current, clock.now());
      await contributions.update(next);
      return next;
    });
    if (reserved.checkoutSessionId !== null) {
      const ended = await payments.expireCheckoutSession(reserved.checkoutSessionId);
      if (ended === 'complete') await this.#completed(contributionId, reserved.checkoutSessionId);
    }
    const ids = {
      [CONTRIBUTION_METADATA.contributionId]: reserved.id,
      [CONTRIBUTION_METADATA.costId]: cost.id,
    };
    const opened = await payments.createPaymentCheckout({
      customerId: null,
      amountCents: reserved.amountCents,
      currency: reserved.currency,
      description: `Share of ${cost.purpose}`,
      successUrl: `${webUrl}/contributions?paid=1`,
      cancelUrl: `${webUrl}/contributions`,
      expiresAt: checkoutExpiresAt(cost, clock.now()),
      metadata: ids,
      paymentMetadata: ids,
      transferGroup: `cost_${cost.id}`,
      idempotencyKey: `contribution:${reserved.id}:pay:${String(reserved.payAttempts)}`,
    });
    const kept = await unitOfWork.run(async () => {
      const current = await contributions.get(contributionId, { forUpdate: true });
      if (current?.status !== 'requested' || current.payAttempts !== reserved.payAttempts) {
        return current?.status ?? null;
      }
      await contributions.update(openedContribution(current, opened, clock.now()));
      return 'kept';
    });
    if (kept !== 'kept') {
      await payments.expireCheckoutSession(opened.id);
      if (kept === 'paid') throw paid();
      throw new InvalidState(
        'contribution_changed',
        'This share changed meanwhile: open your pay link again.',
      );
    }
    logger.info({ contributionId, attempt: reserved.payAttempts }, 'contribution checkout opened');
    return { url: opened.url, expiresAt: opened.expiresAt };
  }

  /**
   * Brings a share in line with a Checkout Stripe's webhook said completed: once paid, the share
   * is. Checkouts that are no share's, such as pledges', are left alone.
   */
  async syncCheckout(sessionId: string): Promise<void> {
    this.#outsideUnit('syncCheckout');
    if (this.#deps.payments === null) return;
    const checkout = await this.#deps.payments.retrievePaymentCheckout(sessionId);
    const contributionId = checkout?.metadata[CONTRIBUTION_METADATA.contributionId];
    if (contributionId === undefined || checkout?.paymentStatus !== 'paid') return;
    if (checkout.paymentIntentId === null) return;
    await this.#recordPayment(contributionId, checkout.paymentIntentId);
  }

  /**
   * Records what a share's payment moved in the ledger once Stripe settled it, as the share's own
   * entries: the payment and Stripe's fee. A payment the share didn't need (paid twice, or after
   * its cost ended) is refunded, less Stripe's fee, once. Fails while Stripe hasn't settled it, so
   * that its job runs again later.
   */
  async settle(contributionId: string, paymentIntentId: string): Promise<void> {
    this.#outsideUnit('settle');
    const { unitOfWork, contributions, ledger, ids, clock, logger } = this.#deps;
    const payments = this.#payments();
    const contribution = await contributions.get(contributionId);
    if (contribution === null) return;
    const payment = await payments.retrievePayment(paymentIntentId);
    if (payment?.status !== 'succeeded' || payment.charge === null) {
      logger.warn({ contributionId, paymentIntentId }, 'contribution payment not succeeded');
      return;
    }
    const chargeId = payment.charge.id;
    let charge = await payments.retrieveCharge(chargeId);
    if (charge === null || charge.balance === null) {
      throw new Error(`Stripe hasn't settled charge ${chargeId} yet.`);
    }
    const extra = contribution.paymentIntentId !== paymentIntentId;
    if (extra) {
      const amountCents = refundableCents({
        amountCents: charge.amountCents,
        refundedCents: charge.refundedCents,
        grossCents: charge.balance.amountCents,
        feeCents: charge.balance.feeCents,
      });
      if (amountCents > 0 && !payment.charge.disputed) {
        await payments.refundPayment({
          paymentIntentId,
          amountCents,
          metadata: { [CONTRIBUTION_METADATA.contributionId]: contributionId },
          idempotencyKey: `contribution:${contributionId}:refund:${paymentIntentId}:${String(amountCents)}`,
        });
        logger.info({ contributionId, paymentIntentId, amountCents }, 'extra share refunded');
        charge = await payments.retrieveCharge(chargeId);
      }
      if (charge?.refunds.some(({ balance }) => balance === null) !== false) {
        throw new Error(`Stripe hasn't settled the refund of charge ${chargeId} yet.`);
      }
    }
    const drafts = entryDraftsFor(charge, 'cost_contribution');
    await unitOfWork.run(async () => {
      const at = clock.now();
      await ledger.append(
        drafts.map((draft) => ({
          ...draft,
          id: ids.next(),
          projectId: contribution.projectId,
          incomeId: null,
          memberId: contribution.userId,
          recordedAt: at,
        })),
      );
      if (extra || charge.balance === null) return;
      const current = await contributions.get(contributionId, { forUpdate: true });
      if (current?.paymentIntentId !== paymentIntentId || current.chargeId !== null) return;
      await contributions.update(
        settledContribution(current, chargeId, charge.balance.feeCents, at),
      );
    });
  }

  /** Expires the Checkout of a share no longer asked for; one paid meanwhile is refunded. */
  async expireCheckout(contributionId: string): Promise<void> {
    this.#outsideUnit('expireCheckout');
    const contribution = await this.#deps.contributions.get(contributionId);
    const sessionId = contribution?.checkoutSessionId ?? null;
    if (sessionId === null || contribution?.status === 'requested') return;
    const ended = await this.#payments().expireCheckoutSession(sessionId);
    if (ended === 'complete') await this.syncCheckout(sessionId);
  }

  /**
   * Every hour: reminds each member whose share is still asked for, once a day in the project's
   * own time zone, from the day after Troupe asked until the deadline; and asks for the shares of
   * any cost approved a while ago whose job never ran.
   */
  async sweep(): Promise<void> {
    this.#outsideUnit('sweep');
    const { unitOfWork, costs, contributions, projects, events, clock } = this.#deps;
    const now = clock.now();
    for (const cost of await costs.withStatus('approved', SWEEP_LIMIT)) {
      const since = cost.decidedAt ?? cost.updatedAt;
      if (now.getTime() - since.getTime() < FUND_GRACE_MS) continue;
      await this.fund(cost.projectId, cost.id);
    }
    for (const asked of await contributions.requested(SWEEP_LIMIT)) {
      const [project, read] = await Promise.all([
        projects.get(asked.projectId),
        costs.get(asked.projectId, asked.costId),
      ]);
      if (project === null || read === null) continue;
      const day = localTime(now, project.timezone).day;
      const askedOn = localTime(asked.createdAt, project.timezone).day;
      if (!reminderDue(asked, read, day, askedOn, now)) continue;
      await unitOfWork.run(async () => {
        // Again under the locks: it may have been paid, or its cost ended, meanwhile.
        const cost = await costs.get(asked.projectId, asked.costId, { forUpdate: true });
        const current = await contributions.get(asked.id, { forUpdate: true });
        if (cost === null || current === null) return;
        if (!reminderDue(current, cost, day, askedOn, now)) return;
        await contributions.update(remindedContribution(current, day, now));
        await events.record({
          type: 'contribution.reminded',
          projectId: project.id,
          actor: systemActor(project.createdBy),
          audience: { kind: 'users', userIds: [current.userId] },
          payload: askedPayload(current, cost, project.timezone),
        });
      });
    }
  }

  async #recordPayment(contributionId: string, paymentIntentId: string): Promise<void> {
    const { unitOfWork, contributions, costs, projects, jobs, events, clock, logger } = this.#deps;
    const found = await contributions.get(contributionId);
    if (found === null) {
      logger.warn({ contributionId, paymentIntentId }, 'payment names no contribution');
      return;
    }
    const outcome = await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(found.projectId);
      const cost = await costs.get(found.projectId, found.costId, { forUpdate: true });
      const current = await contributions.get(contributionId, { forUpdate: true });
      if (project === null || cost === null || current === null) return null;
      if (current.paymentIntentId === paymentIntentId) return null;
      const settle = () =>
        jobs.enqueue(
          SETTLE_CONTRIBUTION_QUEUE,
          { contributionId, paymentIntentId },
          { key: paymentIntentId },
        );
      if (current.status !== 'requested' || cost.status !== 'funding') {
        // Paid twice, or after its cost ended: settling it refunds it, less Stripe's fee.
        await settle();
        return 'extra';
      }
      const at = clock.now();
      await contributions.update(paidContribution(current, paymentIntentId, at));
      const actor = systemActor(current.userId);
      await events.record({
        type: 'contribution.paid',
        projectId: cost.projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          costId: cost.id,
          contributionId,
          userId: current.userId,
          amountCents: current.amountCents,
          currency: current.currency,
        },
      });
      // Settled first: releasing the money needs every payment settled (#44).
      await settle();
      if (allPaid(await contributions.ofCost(cost.id))) {
        await this.#funded(cost, fundedCost(cost, at), actor, 'all_paid');
      }
      return 'paid';
    });
    if (outcome !== null) {
      logger.info({ contributionId, paymentIntentId, outcome }, 'contribution payment recorded');
    }
  }

  /** Saves the cost as funded, and sends its money to its buyer after the unit (#44). */
  async #funded(
    before: Cost,
    cost: Cost,
    actor: EventActor,
    rule: 'nothing_owed' | 'all_paid',
  ): Promise<void> {
    const { costs, history, jobs, events } = this.#deps;
    await costs.update(cost);
    await history.record(before, cost, { rule });
    await jobs.enqueue(
      RELEASE_COST_QUEUE,
      { projectId: cost.projectId, costId: cost.id },
      { key: `cost-release:${cost.id}` },
    );
    await events.record({
      type: 'cost.funded',
      projectId: cost.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        costId: cost.id,
        version: cost.version,
        totalCents: cost.totalCents,
        currency: cost.currency,
        buyerId: cost.buyerId,
      },
    });
  }

  /**
   * Records a Checkout that turned out complete, then refuses the request that found it: the share
   * is paid, or will be once Stripe confirms the payment.
   */
  async #completed(contributionId: string, sessionId: string): Promise<never> {
    await this.syncCheckout(sessionId);
    const current = await this.#deps.contributions.get(contributionId);
    if (current?.status === 'paid') throw paid();
    throw new InvalidState(
      'contribution_processing',
      'You paid your share: Stripe is confirming the payment, so there is nothing more to pay.',
    );
  }

  async #views(rows: readonly Contribution[]): Promise<ContributionView[]> {
    const { costs, projects } = this.#deps;
    const titled = await projects.getMany([...new Set(rows.map(({ projectId }) => projectId))]);
    const titles = new Map(titled.map(({ id, title }) => [id, title]));
    const views: ContributionView[] = [];
    for (const contribution of rows) {
      const cost = await costs.get(contribution.projectId, contribution.costId);
      if (cost === null) continue;
      const { id, purpose, deadline, status, buyerId } = cost;
      views.push({
        contribution,
        cost: { id, purpose, deadline, status, buyerId },
        project: { id: contribution.projectId, title: titles.get(contribution.projectId) ?? '' },
      });
    }
    return views;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) {
      throw new InvalidState(
        'stripe_off',
        'Payments are off: STRIPE_SECRET_KEY is not set, so no share can be paid.',
      );
    }
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`ContributionService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }
}

/** What asking a member for their share says, and what its notification shows (#25). */
function askedPayload(
  contribution: Contribution,
  cost: Cost,
  timezone: string,
): Record<string, string | number> {
  return {
    costId: cost.id,
    contributionId: contribution.id,
    userId: contribution.userId,
    purpose: cost.purpose,
    amountCents: contribution.amountCents,
    currency: contribution.currency,
    deadline: cost.deadline.toISOString(),
    payBy: localTime(cost.deadline, timezone).day,
  };
}

function paid(): InvalidState {
  return new InvalidState('contribution_paid', 'Your share is paid. Thank you!');
}

/**
 * Ends a cost before its money is released, in the unit that ends it, under the project's lock
 * (#43, #44): saves it as cancelled, with its history; stops asking for the shares still asked
 * for, whose Checkouts are expired after the unit; and gives back the shares paid, less Stripe's
 * fees, after the unit too. The cost is refunding until they all are.
 */
export class ContributionCanceller {
  readonly #deps: Pick<ContributionServiceDeps, 'costs' | 'contributions' | 'jobs' | 'history'>;

  constructor(deps: Pick<ContributionServiceDeps, 'costs' | 'contributions' | 'jobs' | 'history'>) {
    this.#deps = deps;
  }

  /** Saves `cancelled`, which was `before`, and gives back what was paid: the cost as it ends. */
  async cancel(before: Cost, cancelled: Cost, cause: CostChangeCause): Promise<Cost> {
    const { costs, contributions, jobs, history } = this.#deps;
    const at = cancelled.updatedAt;
    await costs.update(cancelled);
    await history.record(before, cancelled, cause);
    let paid = 0;
    for (const contribution of await contributions.ofCost(cancelled.id, { forUpdate: true })) {
      if (contribution.status === 'paid') {
        paid += 1;
        await jobs.enqueue(
          REFUND_CONTRIBUTION_QUEUE,
          { contributionId: contribution.id },
          { key: `contribution-refund:${contribution.id}` },
        );
        continue;
      }
      if (contribution.status !== 'requested') continue;
      await contributions.update(cancelledContribution(contribution, at));
      if (contribution.checkoutSessionId === null) continue;
      await jobs.enqueue(
        EXPIRE_CONTRIBUTION_CHECKOUT_QUEUE,
        { contributionId: contribution.id },
        { key: contribution.id },
      );
    }
    if (paid === 0) return cancelled;
    const refunding = refundingCost(cancelled, at);
    await costs.update(refunding);
    await history.record(cancelled, refunding, { rule: 'refunds_started' }, { refunds: paid });
    return refunding;
  }
}

const checkoutObject = z.looseObject({
  data: z.looseObject({
    object: z.looseObject({ id: z.string(), mode: z.string().optional() }),
  }),
});

/**
 * What collecting shares does with Stripe's events: a payment-mode Checkout that completed, paid
 * at once or, for a slower way to pay, once it succeeded. Checkouts that are no share's are left
 * alone.
 */
export function contributionEventHandlers(service: ContributionService): StripeEventHandler[] {
  return [
    {
      name: 'contributions.checkouts',
      types: ['checkout.session.completed', 'checkout.session.async_payment_succeeded'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        const session = checkoutObject.parse(event.payload).data.object;
        if (session.mode !== 'payment') return;
        await service.syncCheckout(session.id);
      },
    },
  ];
}
