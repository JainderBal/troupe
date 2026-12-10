import { refundableCents } from '../domain/collection.js';
import {
  allRefunded,
  type Contribution,
  CONTRIBUTION_METADATA,
  refundedContribution,
  releasedContribution,
  settled,
} from '../domain/contributions.js';
import {
  type Cost,
  costPastDeadline,
  RECEIPT_DUE_MS,
  receiptOverdue,
  receiptRemindedCost,
  refundedCost,
  releaseHeldCost,
  releaseHeldUntil,
  releasedCost,
} from '../domain/costs.js';
import { systemActor } from '../domain/events.js';
import { entryDraftsFor, heldOf } from '../domain/ledger.js';
import { readyToBePaid } from '../domain/payout-accounts.js';
import { localTime } from '../domain/timezones.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Payments, TransferRecord } from '../ports/payments.js';
import type { ContributionRepository } from '../repositories/contributions.js';
import type { CostRepository } from '../repositories/costs.js';
import type { LedgerRepository } from '../repositories/ledger.js';
import type { PayoutAccountRepository } from '../repositories/payout-accounts.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { RELEASE_COST_QUEUE, REFUND_CONTRIBUTION_QUEUE } from './contributions.js';
import type { CostHistory } from './cost-history.js';
import type { CostLapser } from './cost-lapser.js';
import type { EventRecorder } from './events.js';

/** The most each step of the sweep reads at once. */
const SWEEP_LIMIT = 500;

/** A job's key that lets the sweep start it again at most once an hour. */
function hourlyKey(queue: string, id: string, at: Date): string {
  return `${queue}:${id}:${at.toISOString().slice(0, 13)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CostReleaseServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly costs: CostRepository;
  readonly contributions: ContributionRepository;
  readonly projects: Pick<ProjectRepository, 'getForUpdate'>;
  /** Where a buyer receives the money (#37). */
  readonly payoutAccounts: Pick<PayoutAccountRepository, 'get'>;
  readonly ledger: Pick<LedgerRepository, 'append'>;
  /** Cancels a cost whose deadline passed, or whose buyer couldn't be paid in time. */
  readonly lapser: Pick<CostLapser, 'lapseOne'>;
  readonly history: CostHistory;
  /** Null when Stripe is off. */
  readonly payments: Payments | null;
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly ids: IdGenerator;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** What one sweep did. */
export interface CostSweep {
  /** Costs cancelled as their deadline passed before everyone paid. */
  readonly lapsed: number;
  /** Released costs whose members heard that their receipt is overdue. */
  readonly reminded: number;
  /** Releases and refunds started again. */
  readonly restarted: number;
  readonly failed: number;
}

/**
 * Where a cost's money goes once its rules decide (#44): to its buyer, once everyone paid their
 * share; or back to the members who paid, once it ends before that. Nobody, person or agent,
 * moves it by hand: these jobs do, and each change goes in the cost's history. Stripe is never
 * called inside a unit of work, and every call to it is safe to make again.
 */
export class CostReleaseService {
  readonly #deps: CostReleaseServiceDeps;

  constructor(deps: CostReleaseServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Sends a funded cost's money to its buyer: for each share paid, what Stripe holds of its
   * payment, which is what the member paid less Stripe's fee, from that payment's own charge.
   * While the buyer's payout account can't receive money, the money is held for them, and they are
   * told once; if it still can't a week after funding, or by the deadline if later, the cost is
   * cancelled and everyone who paid is refunded. Once released, a cost can't be cancelled, and
   * what fails to go is sent again until it does. Safe to run twice.
   *
   * @throws while Stripe hasn't settled a share's payment, or a transfer fails, so that it runs
   *   again
   */
  async release(projectId: string, costId: string): Promise<void> {
    this.#outsideUnit('release');
    const { costs, contributions, payoutAccounts } = this.#deps;
    const cost = await costs.get(projectId, costId);
    if (cost === null) return;
    if (cost.status === 'funded') {
      const paid = (await contributions.ofCost(costId)).filter(({ status }) => status === 'paid');
      if (paid.length > 0 && !readyToBePaid(await payoutAccounts.get(cost.buyerId))) {
        if ((await this.#hold(cost, paid)) !== 'ready') return;
      }
      if (!paid.every((contribution) => settled(contribution))) {
        throw new Error(`Cost ${costId} waits for Stripe to settle the payments of its shares.`);
      }
      await this.#commit(cost, paid.length);
    }
    await this.#send(projectId, costId);
  }

  /**
   * Gives back a paid share of a cost that ended before its money was released: what the member
   * paid, less the share of it Stripe kept as its fee, less anything given back already. Troupe
   * never pays Stripe's fees. A disputed payment is left to the member's bank. Records what moved
   * in the ledger, and the cost as refunded once every share is. Safe to run twice: the refund's
   * key names its amount, and Stripe never gives back more than is left of a payment.
   *
   * @throws while Stripe hasn't settled the payment or its refund, so that it runs again
   */
  async refund(contributionId: string): Promise<void> {
    this.#outsideUnit('refund');
    const { unitOfWork, costs, contributions, projects, ledger, history, ids, events, clock } =
      this.#deps;
    const contribution = await contributions.get(contributionId);
    if (contribution?.status !== 'paid' || contribution.releasedAt !== null) return;
    const cost = await costs.get(contribution.projectId, contribution.costId);
    if (cost?.status !== 'refunding') return;
    const payments = this.#payments();
    // A paid share has its payment: the table checks it.
    const paymentIntentId = contribution.paymentIntentId!;
    const payment = await payments.retrievePayment(paymentIntentId);
    if (payment === null || payment.charge === null) {
      throw new Error(`Stripe has no charge of payment ${paymentIntentId} for Troupe to refund.`);
    }
    const chargeId = payment.charge.id;
    let charge = await payments.retrieveCharge(chargeId);
    if (charge === null || charge.balance === null) {
      throw new Error(`Stripe hasn't settled charge ${chargeId} yet.`);
    }
    const amountCents = payment.charge.disputed
      ? 0
      : refundableCents({
          amountCents: charge.amountCents,
          refundedCents: charge.refundedCents,
          grossCents: charge.balance.amountCents,
          feeCents: charge.balance.feeCents,
        });
    let refundId: string | null = null;
    if (amountCents > 0) {
      const refund = await payments.refundPayment({
        paymentIntentId,
        amountCents,
        metadata: { [CONTRIBUTION_METADATA.contributionId]: contributionId },
        idempotencyKey: `contribution:${contributionId}:refund:${String(amountCents)}`,
      });
      refundId = refund.id;
      charge = await payments.retrieveCharge(chargeId);
    }
    if (charge === null || charge.refunds.some(({ balance }) => balance === null)) {
      throw new Error(`Stripe hasn't settled the refund of charge ${chargeId} yet.`);
    }
    const drafts = entryDraftsFor(charge, 'cost_contribution');
    const outcome = await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(contribution.projectId);
      const locked = await costs.get(contribution.projectId, contribution.costId, {
        forUpdate: true,
      });
      const current = await contributions.get(contributionId, { forUpdate: true });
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
      if (project === null || locked === null) return null;
      if (current?.status !== 'paid' || current.releasedAt !== null) return null;
      const done = refundedContribution(current, refundId, at);
      await contributions.update(done);
      const actor = systemActor(project.createdBy);
      await events.record({
        type: 'contribution.refunded',
        projectId: project.id,
        actor,
        audience: { kind: 'members' },
        payload: {
          costId: locked.id,
          contributionId,
          userId: done.userId,
          refundedCents: amountCents,
          currency: done.currency,
        },
      });
      if (locked.status !== 'refunding') return 'refunded';
      if (!allRefunded(await contributions.ofCost(locked.id))) return 'refunded';
      const refunded = refundedCost(locked, at);
      await costs.update(refunded);
      await history.record(locked, refunded, { rule: 'all_refunded' });
      await events.record({
        type: 'cost.refunded',
        projectId: project.id,
        actor,
        audience: { kind: 'members' },
        payload: { costId: refunded.id, version: refunded.version },
      });
      return 'cost_refunded';
    });
    if (outcome !== null) {
      this.#deps.logger.info(
        { contributionId, refundedCents: amountCents, outcome },
        'cost share refunded',
      );
    }
  }

  /**
   * Starts the release of every funded cost a buyer buys, once their payout account can receive
   * money (#37): what was held for them goes. In the unit of the consumer that heard the account
   * changed; `key` makes each start once per change.
   */
  async queueReleases(buyerId: string, key: string): Promise<number> {
    const { costs, jobs } = this.#deps;
    const funded = await costs.boughtBy(buyerId, 'funded');
    for (const cost of funded) {
      await jobs.enqueue(
        RELEASE_COST_QUEUE,
        { projectId: cost.projectId, costId: cost.id },
        { key: `cost-release:${cost.id}:${key}` },
      );
    }
    return funded.length;
  }

  /**
   * Every hour: starts again, at most once an hour each, the release of every funded cost and of
   * every released one with money still to send, and the refund of every share still paid of a
   * cost being refunded, so that a job that gave up, as when Stripe was down for long, runs again,
   * and a held release looks again at its buyer's account. Then cancels each cost whose deadline
   * passed before everyone paid, refunding whoever paid, and tells everyone in a project of a
   * receipt overdue, once per cost. Each cost on its own: one that fails is logged and left for
   * the next sweep. Never calls Stripe itself.
   */
  async sweep(): Promise<CostSweep> {
    const { costs, clock, logger } = this.#deps;
    const now = clock.now();
    const restarted = await this.#restart(now);
    let failed = 0;
    const each = async (
      found: readonly Cost[],
      step: (cost: Cost) => Promise<boolean>,
      what: string,
    ): Promise<number> => {
      let done = 0;
      for (const cost of found) {
        try {
          if (await step(cost)) done += 1;
        } catch (error) {
          failed += 1;
          logger.warn({ costId: cost.id, err: errorText(error) }, `cost not ${what}`);
        }
      }
      return done;
    };
    const lapsed = await each(
      await costs.pastDeadline(now, SWEEP_LIMIT),
      (cost) => this.#lapsePastDeadline(cost),
      'cancelled at its deadline',
    );
    const reminded = await each(
      await costs.receiptsOverdue(new Date(now.getTime() - RECEIPT_DUE_MS), SWEEP_LIMIT),
      (cost) => this.#remindReceipt(cost),
      'reminded of its receipt',
    );
    const swept = { lapsed, reminded, restarted, failed };
    if (lapsed + reminded + restarted + failed > 0) logger.info(swept, 'costs swept');
    return swept;
  }

  /**
   * Starts again the release of every funded cost and of every released one with money still to
   * send, and the refund of every share still paid of a cost being refunded, at most once an hour
   * each. Returns how many it started.
   */
  async #restart(now: Date): Promise<number> {
    const { costs, contributions, jobs } = this.#deps;
    const releasing = new Map<string, string>();
    for (const cost of await costs.withStatus('funded', SWEEP_LIMIT)) {
      releasing.set(cost.id, cost.projectId);
    }
    for (const share of await contributions.awaitingRelease(SWEEP_LIMIT)) {
      releasing.set(share.costId, share.projectId);
    }
    let restarted = 0;
    for (const [costId, projectId] of releasing) {
      const key = hourlyKey(RELEASE_COST_QUEUE, costId, now);
      if ((await jobs.enqueue(RELEASE_COST_QUEUE, { projectId, costId }, { key })) !== null) {
        restarted += 1;
      }
    }
    for (const cost of await costs.withStatus('refunding', SWEEP_LIMIT)) {
      for (const share of await contributions.ofCost(cost.id)) {
        if (share.status !== 'paid') continue;
        const key = hourlyKey(REFUND_CONTRIBUTION_QUEUE, share.id, now);
        const payload = { contributionId: share.id };
        if ((await jobs.enqueue(REFUND_CONTRIBUTION_QUEUE, payload, { key })) !== null) {
          restarted += 1;
        }
      }
    }
    return restarted;
  }

  /**
   * Holds a funded cost's money for a buyer whose payout account can't receive it yet, telling
   * them once; or cancels the cost once the hold ran out. `ready` when the account can receive it
   * after all; null when the cost isn't funded any more.
   */
  async #hold(
    cost: Cost,
    paid: readonly Contribution[],
  ): Promise<'held' | 'lapsed' | 'ready' | null> {
    const { unitOfWork, costs, projects, payoutAccounts, lapser, history, events, clock, logger } =
      this.#deps;
    const outcome = await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(cost.projectId);
      const current = await costs.get(cost.projectId, cost.id, { forUpdate: true });
      if (project === null || current?.status !== 'funded') return null;
      if (readyToBePaid(await payoutAccounts.get(current.buyerId))) return 'ready';
      const now = clock.now();
      const actor = systemActor(project.createdBy);
      const until = releaseHeldUntil(current);
      if (now.getTime() >= until.getTime()) {
        await lapser.lapseOne(current, actor, 'buyer_not_ready');
        return 'lapsed';
      }
      if (current.releaseHeldAt !== null) return 'held';
      const held = releaseHeldCost(current, now);
      await costs.update(held);
      const holdUntil = localTime(until, project.timezone).day;
      await history.record(current, held, { rule: 'release_held' }, { holdUntil });
      await events.record({
        type: 'cost.release_held',
        projectId: project.id,
        actor,
        audience: { kind: 'members' },
        payload: {
          costId: held.id,
          version: held.version,
          buyerId: held.buyerId,
          purpose: held.purpose,
          amountCents: paid.reduce((total, { amountCents }) => total + amountCents, 0),
          currency: held.currency,
          holdUntil,
        },
      });
      return 'held';
    });
    if (outcome === 'held' || outcome === 'lapsed') {
      logger.info({ projectId: cost.projectId, costId: cost.id, outcome }, 'cost release held');
    }
    return outcome;
  }

  /** Releases a funded cost, under the locks: from then on, it can't be cancelled. */
  async #commit(cost: Cost, shares: number): Promise<void> {
    const { unitOfWork, costs, projects, history, events, clock } = this.#deps;
    await unitOfWork.run(async () => {
      const project = await projects.getForUpdate(cost.projectId);
      const current = await costs.get(cost.projectId, cost.id, { forUpdate: true });
      if (project === null || current?.status !== 'funded') return;
      const released = releasedCost(current, clock.now());
      await costs.update(released);
      await history.record(current, released, { rule: 'released' }, { shares });
      await events.record({
        type: 'cost.released',
        projectId: project.id,
        actor: systemActor(project.createdBy),
        audience: { kind: 'members' },
        payload: {
          costId: released.id,
          version: released.version,
          buyerId: released.buyerId,
          shares,
        },
      });
    });
  }

  /**
   * Sends each paid share of a released cost that hasn't gone yet to its buyer, and records it.
   * Stripe forgets an idempotency key after a day, so the transfers already made for the cost are
   * read first, and none is made twice.
   */
  async #send(projectId: string, costId: string): Promise<void> {
    const { unitOfWork, costs, contributions, payoutAccounts, ledger, ids, clock, logger } =
      this.#deps;
    const cost = await costs.get(projectId, costId);
    if (cost?.status !== 'released' && cost?.status !== 'completed') return;
    const pending = (await contributions.ofCost(costId)).filter(
      ({ status, releasedAt }) => status === 'paid' && releasedAt === null,
    );
    if (pending.length === 0) return;
    const account = await payoutAccounts.get(cost.buyerId);
    if (account === null) {
      throw new Error(`The buyer of cost ${costId} has no payout account to receive its money.`);
    }
    const payments = this.#payments();
    const group = `cost_${costId}`;
    const made = new Map<string, TransferRecord>();
    for (const transfer of await payments.listTransfers(group)) {
      const contributionId = transfer.metadata[CONTRIBUTION_METADATA.contributionId];
      if (contributionId !== undefined) made.set(contributionId, transfer);
    }
    let sentCents = 0;
    for (const contribution of pending) {
      if (!settled(contribution)) {
        throw new Error(`Contribution ${contribution.id} waits for Stripe to settle its payment.`);
      }
      const charge = await payments.retrieveCharge(contribution.chargeId);
      const held = charge === null ? null : heldOf(charge);
      if (held === null) throw new Error(`Stripe hasn't settled charge ${contribution.chargeId}.`);
      let transfer = made.get(contribution.id) ?? null;
      if (transfer === null && held.cents > 0) {
        transfer = await payments.createTransfer({
          destination: account.stripeAccountId,
          amountCents: held.cents,
          currency: held.currency,
          sourceChargeId: contribution.chargeId,
          group,
          metadata: {
            [CONTRIBUTION_METADATA.contributionId]: contribution.id,
            [CONTRIBUTION_METADATA.costId]: costId,
          },
          idempotencyKey: `contribution:${contribution.id}:release`,
        });
      }
      await unitOfWork.run(async () => {
        const current = await contributions.get(contribution.id, { forUpdate: true });
        if (current?.status !== 'paid' || current.releasedAt !== null) return;
        const at = clock.now();
        await contributions.update(releasedContribution(current, transfer?.id ?? null, at));
        if (transfer === null) return;
        await ledger.append([
          {
            id: ids.next(),
            projectId,
            kind: 'cost_release',
            cents: -transfer.amountCents,
            currency: held.currency,
            incomeId: null,
            memberId: cost.buyerId,
            balanceTransactionId: transfer.balanceTransactionId,
            occurredAt: transfer.createdAt,
            recordedAt: at,
          },
        ]);
      });
      sentCents += transfer?.amountCents ?? 0;
    }
    logger.info({ projectId, costId, shares: pending.length, sentCents }, 'cost money released');
  }

  /** Cancels a cost whose deadline passed before everyone paid, under the locks. */
  async #lapsePastDeadline(found: Cost): Promise<boolean> {
    const { unitOfWork, costs, projects, lapser, clock } = this.#deps;
    return unitOfWork.run(async () => {
      const project = await projects.getForUpdate(found.projectId);
      const cost = await costs.get(found.projectId, found.id, { forUpdate: true });
      if (project === null || cost === null || !costPastDeadline(cost, clock.now())) return false;
      await lapser.lapseOne(cost, systemActor(project.createdBy), 'deadline_passed');
      return true;
    });
  }

  /** Tells everyone in the project that a released cost's receipt is overdue, once. */
  async #remindReceipt(found: Cost): Promise<boolean> {
    const { unitOfWork, costs, projects, history, events, clock } = this.#deps;
    return unitOfWork.run(async () => {
      const project = await projects.getForUpdate(found.projectId);
      const cost = await costs.get(found.projectId, found.id, { forUpdate: true });
      const now = clock.now();
      if (project === null || cost === null || !receiptOverdue(cost, now)) return false;
      const reminded = receiptRemindedCost(cost, now);
      await costs.update(reminded);
      await history.record(cost, reminded, { rule: 'receipt_overdue' });
      await events.record({
        type: 'cost.receipt_overdue',
        projectId: project.id,
        actor: systemActor(project.createdBy),
        audience: { kind: 'members' },
        payload: {
          costId: cost.id,
          version: cost.version,
          purpose: cost.purpose,
          buyerId: cost.buyerId,
        },
      });
      return true;
    });
  }

  #payments(): Payments {
    if (this.#deps.payments === null) {
      throw new Error('Payments are off: STRIPE_SECRET_KEY is not set, so no money moves.');
    }
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`CostReleaseService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }
}
