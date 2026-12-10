import type { CostChange } from '../domain/cost-changes.js';
import {
  approvedCost,
  assertReceiptDue,
  cancelledCost,
  completedCost,
  type Cost,
  type CostCounterInput,
  type CostInput,
  type CostReceiptInput,
  type CostRules,
  type CostStatus,
  costAwaiting,
  costNotFound,
  costUnanimous,
  counteredCost,
  declinedCost,
  newCost,
  parseCost,
  parseCostReceipt,
  withCostApproval,
} from '../domain/costs.js';
import {
  askedPayload,
  type ContributionStatus,
  remindedContribution,
  type ReminderSkip,
  reminderSkip,
} from '../domain/contributions.js';
import { InvalidState } from '../domain/errors.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { inWorkspace } from '../domain/policies.js';
import { DEFAULT_CURRENCY } from '../domain/terms.js';
import { localTime } from '../domain/timezones.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import { assetNotFound, type AssetRepository } from '../repositories/assets.js';
import type { ContributionRepository } from '../repositories/contributions.js';
import type { CostRepository } from '../repositories/costs.js';
import type { MembershipRepository } from '../repositories/projects.js';
import { taskNotFound, type TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertAllowed, assertWebActor, type Authz } from './authz.js';
import { type ContributionCanceller, FUND_COST_QUEUE } from './contributions.js';
import type { CostHistory } from './cost-history.js';
import type { EventRecorder } from './events.js';

/** A cost as the project's people see it. */
export interface CostView {
  readonly cost: Cost;
  /** Who has yet to approve its version, in the order of the shares; none once it isn't open. */
  readonly awaiting: readonly string[];
}

/** A cost proposed for a task's work. */
export interface CostProposalInput extends CostInput {
  readonly taskId: string;
}

export interface CostsInput {
  /** Only costs in this status. */
  readonly status?: CostStatus | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface CostVersionInput {
  /** The version answered, as read: a superseded one is a conflict. */
  readonly version: number;
}

export interface CostDeclineInput extends CostVersionInput {
  readonly reason: string;
}

export interface CostCancelInput {
  readonly reason: string;
}

export interface CostServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly costs: CostRepository;
  readonly tasks: Pick<TaskRepository, 'get'>;
  readonly memberships: MembershipRepository;
  /** The agreement in force, whose currency a cost takes. */
  readonly agreements: Pick<AgreementRepository, 'current'>;
  /** The most one cost is: `COST_MAX_CENTS`. */
  readonly maxCents: number;
  /** What each member was asked for, once the cost was approved (#43), and their reminders (#45). */
  readonly contributions: Pick<ContributionRepository, 'ofCost' | 'update'>;
  /** Stops asking for the shares of a cost that ends. */
  readonly canceller: ContributionCanceller;
  /** Asks for the shares of a cost everyone approved. */
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  /** Each cost's history (#44). */
  readonly history: CostHistory;
  /** The files and links a receipt shows (#44). */
  readonly assets: Pick<AssetRepository, 'get'>;
  readonly ids: IdGenerator;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
}

function projectForming(): InvalidState {
  return new InvalidState(
    'project_forming',
    'Costs are proposed once the project is active: activate it first.',
    { details: { status: 'forming' } },
  );
}

/**
 * What a member was asked for of a cost, whether they paid, and where the money went (#44): never
 * how they paid.
 */
export interface CostContribution {
  readonly userId: string;
  readonly amountCents: number;
  readonly status: ContributionStatus;
  readonly paidAt: Date | null;
  readonly releasedAt: Date | null;
  readonly refundedAt: Date | null;
}

/** Whom a reminder reached (#45), and whom it skipped and why. */
export interface CostReminders {
  readonly reminded: readonly string[];
  readonly skipped: readonly { readonly userId: string; readonly reason: ReminderSkip }[];
}

/** A cost with who has paid their share, once it asked for them (#43). */
export interface CostDetailView extends CostView {
  readonly contributions: readonly CostContribution[];
}

function notCollecting(cost: Cost): InvalidState {
  return new InvalidState(
    'cost_not_collecting',
    "This cost isn't collecting its shares: there is nobody to remind.",
    { details: { status: cost.status } },
  );
}

function view(cost: Cost): CostView {
  return { cost, awaiting: costAwaiting(cost) };
}

/**
 * Shared costs (#42). Whoever created a task proposes what its work costs and how everyone who
 * works in the project splits it, and approves it as they propose it. Any of them answers with a
 * counter-offer, a new version that only its proposer has approved, or approves or declines the
 * version they read. The cost is approved once everyone with a share approved the same version,
 * and then its terms stay as they are; nobody pays before (#43). All of it is by hand, in the web
 * app: no Claude Code proposes, answers or cancels a cost. Approvals take the project's lock, so
 * two at once still approve the cost, and say so, exactly once.
 */
export class CostService {
  readonly #deps: CostServiceDeps;

  constructor(deps: CostServiceDeps) {
    this.#deps = deps;
  }

  /** The project's costs, newest first. */
  async list(actor: Actor, projectId: string, input: CostsInput = {}): Promise<Page<CostView>> {
    const { authz, costs } = this.#deps;
    await authz.require(actor, projectId, 'cost.read');
    const page = pageRequest(input);
    const rows = await costs.list(projectId, {
      status: input.status ?? null,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    return { ...listed, items: listed.items.map(view) };
  }

  /**
   * The cost, with what each member was asked for once everyone approved it and who has paid.
   *
   * @throws NotFound `cost_not_found`
   */
  async get(actor: Actor, projectId: string, costId: string): Promise<CostDetailView> {
    const { authz, costs, contributions } = this.#deps;
    await authz.require(actor, projectId, 'cost.read');
    const cost = await costs.get(projectId, costId);
    if (cost === null) throw costNotFound();
    const asked = await contributions.ofCost(cost.id);
    return {
      ...view(cost),
      contributions: asked.map(
        ({ userId, amountCents, status, paidAt, releasedAt, refundedAt }) => ({
          userId,
          amountCents,
          status,
          paidAt,
          releasedAt,
          refundedAt,
        }),
      ),
    };
  }

  /**
   * Proposes what a task's work costs, as whoever created the task, in an active project, from the
   * web app or their Claude Code (#45). It takes the currency of the agreement in force. Whoever
   * proposes it by hand approves it, so working alone approves it at once; one their Claude Code
   * proposes waits for their own approval too, by hand.
   *
   * @throws NotFound `task_not_found`
   * @throws Forbidden `not_allowed` for anyone but the task's creator
   * @throws InvalidState `project_forming`
   * @throws Validation `cost_invalid`
   */
  async propose(actor: Actor, projectId: string, input: CostProposalInput): Promise<CostView> {
    const { unitOfWork, authz, tasks, costs, agreements, ids, events, clock, logger } = this.#deps;
    const proposed = await unitOfWork.run(async () => {
      // Working in the project first, so that only its people learn which tasks exist; then the
      // task, whose creator alone proposes its costs.
      const access = await authz.require(actor, projectId, 'cost.read', { forUpdate: true });
      const task = await tasks.get(projectId, input.taskId);
      if (task === null) throw taskNotFound();
      assertAllowed(actor, access, 'cost.propose', { createdBy: task.createdBy });
      if (access.project.status !== 'active') throw projectForming();
      const now = clock.now();
      const terms = parseCost(input, await this.#rules(projectId, actor, now));
      const currency = (await agreements.current(projectId))?.currency ?? DEFAULT_CURRENCY;
      const cost = newCost({
        id: ids.next(),
        projectId,
        taskId: task.id,
        proposedBy: actor.userId,
        byHand: actor.via === 'web',
        currency,
        terms,
        now,
      });
      await costs.insert(cost);
      await this.#deps.history.record(null, cost, { actor }, { totalCents: cost.totalCents });
      await events.record({
        type: 'cost.proposed',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          costId: cost.id,
          taskId: task.id,
          version: cost.version,
          totalCents: cost.totalCents,
          currency,
        },
      });
      return this.#approveIfUnanimous(cost, actor);
    });
    logger.info(
      { projectId, costId: proposed.cost.id, status: proposed.cost.status },
      'cost proposed',
    );
    return proposed;
  }

  /**
   * Answers the open version with the next one: what `input` changes, the rest as it was. Only
   * whoever counters approves the new version, as everyone's approval was of the version before.
   *
   * @throws NotFound `cost_not_found`
   * @throws InvalidState `cost_not_open`
   * @throws Conflict `cost_version_superseded`
   * @throws Validation `cost_invalid`
   */
  async counter(
    actor: Actor,
    projectId: string,
    costId: string,
    input: CostCounterInput,
  ): Promise<CostView> {
    assertWebActor(actor);
    const { unitOfWork, authz, costs, events, clock, logger } = this.#deps;
    const countered = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'cost.respond', { forUpdate: true });
      const cost = await this.#locked(projectId, costId);
      const next = counteredCost(cost, input, await this.#rules(projectId, actor, clock.now()));
      await costs.update(next);
      await this.#deps.history.record(
        cost,
        next,
        { actor },
        { basedOnVersion: cost.version, totalCents: next.totalCents },
      );
      await events.record({
        type: 'cost.countered',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          costId,
          version: next.version,
          basedOnVersion: cost.version,
          totalCents: next.totalCents,
        },
      });
      return this.#approveIfUnanimous(next, actor);
    });
    logger.info({ projectId, costId, version: countered.cost.version }, 'cost countered');
    return countered;
  }

  /**
   * Approves the version read. The last approval approves the cost. Approving again changes
   * nothing.
   *
   * @throws NotFound `cost_not_found`
   * @throws InvalidState `cost_not_open`
   * @throws Conflict `cost_version_superseded`
   */
  async approve(
    actor: Actor,
    projectId: string,
    costId: string,
    input: CostVersionInput,
  ): Promise<CostView> {
    assertWebActor(actor);
    const { unitOfWork, authz, costs, events, clock, logger } = this.#deps;
    const approved = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'cost.respond', { forUpdate: true });
      const cost = await this.#locked(projectId, costId);
      const next = withCostApproval(cost, actor.userId, input.version, clock.now());
      if (next === null) return view(cost);
      await costs.update(next);
      await events.record({
        type: 'cost.member_approved',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { costId, version: next.version, userId: actor.userId },
      });
      return this.#approveIfUnanimous(next, actor);
    });
    logger.info({ projectId, costId, status: approved.cost.status }, 'cost approval given');
    return approved;
  }

  /**
   * Declines the version read: one decline ends the cost. Whoever proposed the version counters
   * it, or cancels the cost, instead.
   *
   * @throws NotFound `cost_not_found`
   * @throws InvalidState `cost_not_open`
   * @throws Conflict `cost_version_superseded` or `own_version`
   * @throws Validation `cost_reason_invalid`
   */
  async decline(
    actor: Actor,
    projectId: string,
    costId: string,
    input: CostDeclineInput,
  ): Promise<CostView> {
    assertWebActor(actor);
    const { unitOfWork, authz, costs, events, clock, logger } = this.#deps;
    const declined = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'cost.respond', { forUpdate: true });
      const cost = await this.#locked(projectId, costId);
      const next = declinedCost(cost, actor.userId, input.version, input.reason, clock.now());
      await costs.update(next);
      await this.#deps.history.record(cost, next, { actor });
      await events.record({
        type: 'cost.declined',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { costId, version: next.version },
      });
      return view(next);
    });
    logger.info({ projectId, costId }, 'cost declined');
    return declined;
  }

  /**
   * Cancels the cost before its money is released, as whoever proposed it or an owner.
   *
   * @throws NotFound `cost_not_found`
   * @throws Forbidden `not_allowed` for a member who did not propose it
   * @throws InvalidState `cost_ended`
   * @throws Validation `cost_reason_invalid`
   */
  async cancel(
    actor: Actor,
    projectId: string,
    costId: string,
    input: CostCancelInput,
  ): Promise<CostView> {
    assertWebActor(actor);
    const { unitOfWork, authz, canceller, events, clock, logger } = this.#deps;
    const cancelled = await unitOfWork.run(async () => {
      const access = await authz.require(actor, projectId, 'cost.read', { forUpdate: true });
      const cost = await this.#locked(projectId, costId);
      assertAllowed(actor, access, 'cost.cancel', { createdBy: cost.proposedBy });
      const next = await canceller.cancel(
        cost,
        cancelledCost(cost, actor.userId, input.reason, clock.now()),
        { actor },
      );
      await events.record({
        type: 'cost.cancelled',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { costId, version: next.version, lapseReason: null, status: next.status },
      });
      return view(next);
    });
    logger.info({ projectId, costId }, 'cost cancelled');
    return cancelled;
  }

  /**
   * Shows what the buyer spent of a released cost's money, as its buyer (#44): the amount, the
   * receipt's file or link from the project's own, unless the cost needs none, and a note. The
   * cost is completed. Once only: a receipt isn't changed after.
   *
   * @throws NotFound `cost_not_found` or `asset_not_found`
   * @throws Forbidden `not_allowed` for anyone but the buyer
   * @throws InvalidState `cost_not_released`
   * @throws Validation `cost_receipt_invalid`
   */
  async receipt(
    actor: Actor,
    projectId: string,
    costId: string,
    input: CostReceiptInput,
  ): Promise<CostView> {
    assertWebActor(actor);
    const { unitOfWork, authz, costs, assets, history, events, clock, logger, maxCents } =
      this.#deps;
    const completed = await unitOfWork.run(async () => {
      const access = await authz.require(actor, projectId, 'cost.read', { forUpdate: true });
      const cost = await this.#locked(projectId, costId);
      assertAllowed(actor, access, 'cost.receipt', { createdBy: cost.buyerId });
      assertReceiptDue(cost);
      const receipt = parseCostReceipt(cost, input, maxCents);
      if (receipt.assetId !== null) {
        const asset = await assets.get(projectId, receipt.assetId);
        if (asset?.scope !== 'project' || asset.status !== 'ready') throw assetNotFound();
      }
      const next = completedCost(cost, receipt, clock.now());
      await costs.update(next);
      await history.record(
        cost,
        next,
        { actor },
        { spentCents: receipt.spentCents, withFile: receipt.assetId !== null },
      );
      await events.record({
        type: 'cost.completed',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          costId,
          version: next.version,
          spentCents: receipt.spentCents,
          currency: next.currency,
          assetId: receipt.assetId,
        },
      });
      return view(next);
    });
    logger.info({ projectId, costId }, 'cost receipt shown');
    return completed;
  }

  /**
   * The cost's history (#44): every change to it, oldest first, with who made it or the rule that
   * did.
   *
   * @throws NotFound `cost_not_found`
   */
  async history(actor: Actor, projectId: string, costId: string): Promise<CostChange[]> {
    const { authz, costs, history } = this.#deps;
    await authz.require(actor, projectId, 'cost.read');
    const cost = await costs.get(projectId, costId);
    if (cost === null) throw costNotFound();
    return history.of(cost.id);
  }

  /**
   * Reminds each member whose share of the cost is still asked for (#45), for whoever asks, from
   * the web app or their Claude Code: at most once a day each, in the project's own time zone, and
   * not on the day Troupe asked, whoever reminds them, the hourly reminders included (§53). Never
   * the caller themself. The reminder says who sent it, and how.
   *
   * @throws NotFound `cost_not_found`
   * @throws InvalidState `cost_not_collecting` unless the cost is collecting its shares
   */
  async remind(actor: Actor, projectId: string, costId: string): Promise<CostReminders> {
    const { unitOfWork, authz, contributions, events, clock, logger } = this.#deps;
    const reminders = await unitOfWork.run(async () => {
      const access = await authz.require(actor, projectId, 'cost.remind', { forUpdate: true });
      const cost = await this.#locked(projectId, costId);
      if (cost.status !== 'funding') throw notCollecting(cost);
      const { timezone } = access.project;
      const now = clock.now();
      const day = localTime(now, timezone).day;
      const reminded: string[] = [];
      const skipped: { userId: string; reason: ReminderSkip }[] = [];
      for (const share of await contributions.ofCost(cost.id, { forUpdate: true })) {
        if (share.status !== 'requested' || share.userId === actor.userId) continue;
        const askedOn = localTime(share.createdAt, timezone).day;
        const reason = reminderSkip(share, cost, day, askedOn, now);
        if (reason !== null) {
          skipped.push({ userId: share.userId, reason });
          continue;
        }
        await contributions.update(remindedContribution(share, day, now));
        await events.record({
          type: 'contribution.reminded',
          projectId,
          actor,
          audience: { kind: 'users', userIds: [share.userId] },
          payload: askedPayload(share, cost, timezone),
        });
        reminded.push(share.userId);
      }
      return { reminded, skipped };
    });
    logger.info(
      { projectId, costId, reminded: reminders.reminded.length, via: actor.via },
      'cost contributors reminded',
    );
    return reminders;
  }

  /**
   * The cost approved, once everyone with a share approved its version, and its shares asked for
   * after the unit (#43); else as it is.
   */
  async #approveIfUnanimous(cost: Cost, actor: Actor): Promise<CostView> {
    const { costs, jobs, history, events, clock } = this.#deps;
    if (!costUnanimous(cost)) return view(cost);
    const approved = approvedCost(cost, actor.userId, clock.now());
    await costs.update(approved);
    await history.record(cost, approved, { actor });
    await events.record({
      type: 'cost.approved',
      projectId: approved.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        costId: approved.id,
        version: approved.version,
        totalCents: approved.totalCents,
        currency: approved.currency,
        buyerId: approved.buyerId,
      },
    });
    await jobs.enqueue(
      FUND_COST_QUEUE,
      { projectId: approved.projectId, costId: approved.id },
      { key: `cost-fund:${approved.id}` },
    );
    return view(approved);
  }

  /** The cost, locked. @throws NotFound `cost_not_found` */
  async #locked(projectId: string, costId: string): Promise<Cost> {
    const cost = await this.#deps.costs.get(projectId, costId, { forUpdate: true });
    if (cost === null) throw costNotFound();
    return cost;
  }

  /** What a version is checked against: everyone who works in the project now, in join order. */
  async #rules(projectId: string, actor: Actor, now: Date): Promise<CostRules> {
    const members = await this.#deps.memberships.list(projectId);
    return {
      now,
      maxCents: this.#deps.maxCents,
      memberIds: members
        .filter(({ membership }) => inWorkspace(membership.role))
        .map(({ user }) => user.id),
      by: actor.userId,
    };
  }
}
