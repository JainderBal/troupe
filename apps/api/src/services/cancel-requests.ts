import {
  approvedRequest,
  awaiting,
  type CancelRequest,
  cancelRequestNotFound,
  declinedRequest,
  LAST_WARNING,
  newCancelRequest,
  type ShipByWarning,
  shipByCancelDue,
  shipByCancelOn,
  shipByDate,
  shipByWarningDue,
  unanimous,
  withApproval,
  withdrawnRequest,
} from '../domain/cancel-requests.js';
import type { Campaign } from '../domain/campaigns.js';
import { projectCancelledCampaign } from '../domain/collection.js';
import { Conflict, InvalidState } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import { transition } from '../domain/lifecycle.js';
import { inWorkspace } from '../domain/policies.js';
import { closePage, type Project } from '../domain/projects.js';
import { localTime } from '../domain/timezones.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import {
  type CancelRequestRepository,
  cancelRequestOpen,
  type ShipByWarningRepository,
} from '../repositories/cancel-requests.js';
import type { LedgerRepository } from '../repositories/ledger.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertWebActor, type Authz } from './authz.js';
import type { CancelRequestLapser } from './cancel-request-lapser.js';
import type { CostLapser } from './cost-lapser.js';
import type { EventRecorder, NewEvent } from './events.js';
import { REFUND_SALES_QUEUE } from './offers.js';
import type { ProposalCanceller } from './terms.js';

/** How many projects the 90-day rule reads at a time. */
export const SHIP_BY_PAGE = 100;

/** A cancel request as members see it. */
export interface CancelRequestView {
  readonly request: CancelRequest;
  /** Who works in the project and hasn't approved yet, in their order; none once it ended. */
  readonly awaiting: readonly string[];
}

export interface CancelRequestInput {
  readonly reason: string;
}

export interface CancelDecisionInput {
  readonly requestId: string;
}

/** What one run of the 90-day rule did. */
export interface ShipBySweep {
  readonly warned: number;
  readonly cancelled: number;
  /** Projects it couldn't look at; the next run tries again. */
  readonly failed: number;
}

export interface CancelRequestServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly campaigns: CampaignRepository;
  readonly agreements: AgreementRepository;
  /** Whether the project paid anyone out (#40): then backers' money is spent, and it stays. */
  readonly ledger: Pick<LedgerRepository, 'paidOut'>;
  readonly cancelRequests: CancelRequestRepository;
  readonly lapser: CancelRequestLapser;
  /** Cancels the shared costs not yet released (#42): nothing more is made. */
  readonly costs: Pick<CostLapser, 'lapse'>;
  /** Queues the refund of the project's sales once it is cancelled (#144). */
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly warnings: ShipByWarningRepository;
  readonly proposals: ProposalCanceller;
  readonly ids: IdGenerator;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** What the 90-day rule does about one project now, if anything. */
type ShipByStep =
  | { readonly kind: 'cancel'; readonly shipBy: string }
  | {
      readonly kind: 'warn';
      readonly shipBy: string;
      readonly days: ShipByWarning;
      readonly today: string;
      readonly cancelOn: string;
      readonly releaseDate: string;
    };

function campaignNotCollected(): InvalidState {
  return new InvalidState(
    'campaign_not_collected',
    'Only a project whose campaign collected its pledges is cancelled this way. Cancel a live ' +
      'campaign instead, or complete the project.',
  );
}

function paidOut(): Conflict {
  return new Conflict(
    'paid_out',
    "Members were paid out of what backers paid, so the project can't be cancelled.",
  );
}

/** A campaign that collected: its project is cancelled by vote, or by the rule. */
function assertCollected(campaign: Campaign | null): asserts campaign is Campaign {
  if (campaign?.status !== 'collecting' && campaign?.status !== 'funded') {
    throw campaignNotCollected();
  }
}

/** The project's own date now, `YYYY-MM-DD`: in UTC if its time zone isn't known here. */
function today(now: Date, timezone: string): string {
  try {
    return localTime(now, timezone).day;
  } catch {
    return localTime(now, 'UTC').day;
  }
}

/**
 * Cancelling a funded project (#99). Backers' money is never spent, so a team that won't ship
 * gives it back, all together: an owner asks, with a reason, and everyone who works in the
 * project approves or declines, by hand in the web app; no Claude Code can. One decline ends the
 * request. The last approval cancels the project and its campaign in one unit, and closes the
 * page; the collection sweep then refunds every paid pledge, less Stripe's fee, and lets the rest
 * go (`CollectionService.settle`). A team that goes quiet is cancelled the same way by the 90-day
 * rule, the only way without a vote.
 */
export class CancelRequestService {
  readonly #deps: CancelRequestServiceDeps;

  constructor(deps: CancelRequestServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The project's open request, or else its newest.
   *
   * @throws NotFound `cancel_request_not_found` before anyone asked
   */
  async get(actor: Actor, projectId: string): Promise<CancelRequestView> {
    assertWebActor(actor);
    const { authz, cancelRequests } = this.#deps;
    await authz.require(actor, projectId, 'cancel_request.read');
    const request = await cancelRequests.latest(projectId);
    if (request === null) throw cancelRequestNotFound();
    return this.#view(request);
  }

  /**
   * Asks to cancel the project, as an owner, with why. Only once its campaign collected its
   * pledges, and before anyone was paid out. The owner who asks approves it: in a project they
   * work in alone, that cancels it now.
   *
   * @throws InvalidState `campaign_not_collected`
   * @throws Conflict `paid_out` or `cancel_request_open`
   * @throws Validation `cancel_request_invalid`
   */
  async request(
    actor: Actor,
    projectId: string,
    input: CancelRequestInput,
  ): Promise<CancelRequestView> {
    assertWebActor(actor);
    const { unitOfWork, authz, campaigns, cancelRequests, ledger, ids, events, clock, logger } =
      this.#deps;
    const view = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'cancel_request.create', {
        forUpdate: true,
      });
      const campaign = await campaigns.byProject(projectId, { forUpdate: true });
      assertCollected(campaign);
      if (await ledger.paidOut(projectId)) throw paidOut();
      if ((await cancelRequests.open(projectId)) !== null) throw cancelRequestOpen();
      const now = clock.now();
      const request = newCancelRequest({
        id: ids.next(),
        projectId,
        requestedBy: actor.userId,
        reason: input.reason,
        now,
      });
      await cancelRequests.insert(request);
      await events.record({
        type: 'project.cancel_requested',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { requestId: request.id },
      });
      const working = await this.#working(projectId);
      if (!unanimous(request, working)) return { request, awaiting: awaiting(request, working) };
      const approved = approvedRequest(request, actor.userId, now);
      await this.#cancel(project, campaign, approved, actor, now);
      return { request: approved, awaiting: [] };
    });
    logger.info(
      { projectId, requestId: view.request.id, status: view.request.status },
      'project cancel requested',
    );
    return view;
  }

  /**
   * Approves the open request, as someone who works in the project. The last approval cancels
   * the project. Approving again changes nothing.
   *
   * @throws NotFound `cancel_request_not_found`
   * @throws InvalidState `cancel_request_closed` or `campaign_not_collected`
   * @throws Conflict `paid_out`
   */
  async approve(
    actor: Actor,
    projectId: string,
    input: CancelDecisionInput,
  ): Promise<CancelRequestView> {
    assertWebActor(actor);
    const { unitOfWork, authz, campaigns, cancelRequests, ledger, events, clock, logger } =
      this.#deps;
    const { view, cancelled } = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'cancel_request.decide', {
        forUpdate: true,
      });
      const request = await this.#locked(projectId, input.requestId);
      const now = clock.now();
      const approved = withApproval(request, actor.userId, now);
      const working = await this.#working(projectId);
      if (approved === null) {
        return { view: { request, awaiting: awaiting(request, working) }, cancelled: false };
      }
      await events.record({
        type: 'project.cancel_approved',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { requestId: request.id },
      });
      if (!unanimous(approved, working)) {
        await cancelRequests.update(approved);
        return {
          view: { request: approved, awaiting: awaiting(approved, working) },
          cancelled: false,
        };
      }
      const campaign = await campaigns.byProject(projectId, { forUpdate: true });
      assertCollected(campaign);
      if (await ledger.paidOut(projectId)) throw paidOut();
      const ended = approvedRequest(approved, actor.userId, now);
      await this.#cancel(project, campaign, ended, actor, now);
      return { view: { request: ended, awaiting: [] }, cancelled: true };
    });
    logger.info(
      { projectId, requestId: input.requestId, cancelled },
      cancelled ? 'project cancelled by its members' : 'project cancel approved',
    );
    return view;
  }

  /**
   * Declines the open request, as someone who works in the project: one decline ends it, even
   * from someone who approved it. The owner who asked withdraws it instead.
   *
   * @throws NotFound `cancel_request_not_found`
   * @throws InvalidState `cancel_request_closed`
   * @throws Conflict `own_request`
   */
  async decline(
    actor: Actor,
    projectId: string,
    input: CancelDecisionInput,
  ): Promise<CancelRequestView> {
    assertWebActor(actor);
    const { unitOfWork, authz, cancelRequests, events, clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'cancel_request.decide', { forUpdate: true });
      const request = await this.#locked(projectId, input.requestId);
      const declined = declinedRequest(request, actor.userId, clock.now());
      if (request.requestedBy === actor.userId) {
        throw new Conflict('own_request', 'Withdraw your own request instead of declining it.');
      }
      await cancelRequests.update(declined);
      await events.record({
        type: 'project.cancel_declined',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { requestId: declined.id },
      });
      return { request: declined, awaiting: [] };
    });
    logger.info({ projectId, requestId: input.requestId }, 'project cancel declined');
    return view;
  }

  /**
   * Withdraws the open request, as the owner who made it.
   *
   * @throws NotFound `cancel_request_not_found`
   * @throws Forbidden `not_allowed` for anyone else
   * @throws InvalidState `cancel_request_closed`
   */
  async withdraw(
    actor: Actor,
    projectId: string,
    input: CancelDecisionInput,
  ): Promise<CancelRequestView> {
    assertWebActor(actor);
    const { unitOfWork, authz, cancelRequests, events, clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      // Membership first, so strangers learn nothing; then who asked, whom an `own` grant needs;
      // then the lock, and the request again under it.
      await authz.access(actor, projectId);
      const asked = await cancelRequests.get(projectId, input.requestId);
      if (asked === null) throw cancelRequestNotFound();
      await authz.require(actor, projectId, 'cancel_request.withdraw', {
        forUpdate: true,
        resource: { createdBy: asked.requestedBy },
      });
      const request = await this.#locked(projectId, input.requestId);
      const withdrawn = withdrawnRequest(request, clock.now());
      await cancelRequests.update(withdrawn);
      await events.record({
        type: 'project.cancel_withdrawn',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { requestId: withdrawn.id },
      });
      return { request: withdrawn, awaiting: [] };
    });
    logger.info({ projectId, requestId: input.requestId }, 'project cancel withdrawn');
    return view;
  }

  /**
   * The 90-day rule, every hour: each active project whose campaign was funded ships by 90 days
   * after the release date of the agreement in force, by its own date. Its members are warned 30
   * and 7 days before, each once; on the day, and never sooner than a week after the last warning,
   * Troupe cancels it without a vote, and its backers are refunded. Each project is on its own: one
   * that fails is logged and tried again the next hour.
   */
  async sweepShipBy(): Promise<ShipBySweep> {
    const { campaigns, logger } = this.#deps;
    let warned = 0;
    let cancelled = 0;
    let failed = 0;
    let after: string | null = null;
    for (;;) {
      const page: string[] = await campaigns.fundedActiveProjects(after, SHIP_BY_PAGE);
      for (const projectId of page) {
        try {
          const done = await this.#enforce(projectId);
          if (done === 'warn') warned += 1;
          if (done === 'cancel') cancelled += 1;
        } catch (error) {
          failed += 1;
          logger.warn(
            { projectId, err: error instanceof Error ? error.message : String(error) },
            'ship-by rule not applied yet',
          );
        }
      }
      if (page.length < SHIP_BY_PAGE) break;
      after = page[page.length - 1]!;
    }
    const swept = { warned, cancelled, failed };
    if (warned + cancelled + failed > 0) logger.info(swept, 'ship-by rule swept');
    return swept;
  }

  /**
   * Applies the 90-day rule to one project: reads first, then, only when something is due, does
   * it under the project's and the campaign's locks, reading again.
   */
  async #enforce(projectId: string): Promise<ShipByStep['kind'] | null> {
    const { unitOfWork, projects, campaigns, clock } = this.#deps;
    const project = await projects.get(projectId);
    if (project === null) return null;
    if ((await this.#step(project, await campaigns.byProject(projectId), clock.now())) === null) {
      return null;
    }
    return unitOfWork.run(async () => {
      const locked = await projects.getForUpdate(projectId);
      if (locked === null) return null;
      const campaign = await campaigns.byProject(projectId, { forUpdate: true });
      const now = clock.now();
      const step = await this.#step(locked, campaign, now);
      if (step === null || campaign === null) return null;
      const actor = systemActor(locked.createdBy);
      if (step.kind === 'cancel') {
        await this.#cancel(locked, campaign, null, actor, now, step.shipBy);
        return step.kind;
      }
      const { shipBy, days, today: sentOn, cancelOn, releaseDate } = step;
      if (!(await this.#deps.warnings.record(projectId, shipBy, { days, sentOn }, now))) {
        return null;
      }
      await this.#deps.events.record({
        type: 'project.ship_by_warned',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { releaseDate, shipBy, cancelOn, days },
      });
      return step.kind;
    });
  }

  /** What the 90-day rule does about a project now: cancel it, warn its members, or nothing. */
  async #step(project: Project, campaign: Campaign | null, now: Date): Promise<ShipByStep | null> {
    if (project.status !== 'active' || campaign?.status !== 'funded') return null;
    const { agreements, warnings } = this.#deps;
    const releaseDate = (await agreements.current(project.id))?.releaseDate ?? null;
    // Launching needs a release date, and the terms keep one while the campaign holds money.
    if (releaseDate === null) return null;
    const day = today(now, project.timezone);
    const shipBy = shipByDate(releaseDate);
    const sent = await warnings.sent(project.id, shipBy);
    const last = sent.find(({ days }) => days === LAST_WARNING)?.sentOn ?? null;
    if (shipByCancelDue(day, shipBy, last)) return { kind: 'cancel', shipBy };
    const days = shipByWarningDue(day, shipBy, new Set(sent.map(({ days: of }) => of)));
    if (days === null) return null;
    const cancelOn = shipByCancelOn(shipBy, days, day);
    return { kind: 'warn', shipBy, days, today: day, cancelOn, releaseDate };
  }

  /**
   * Cancels the project and its campaign, in the caller's unit, under both locks: the request
   * that did it is kept as approved, or, when the 90-day rule did, the one open lapses. The page
   * closes, an open terms proposal is cancelled and so is every shared cost not yet released
   * (#42): the project is read-only from now on. The collection sweep settles the campaign next,
   * at once, and a job gives every sale back (#144).
   */
  async #cancel(
    project: Project,
    campaign: Campaign,
    request: CancelRequest | null,
    actor: EventActor,
    at: Date,
    shipBy: string | null = null,
  ): Promise<void> {
    const { projects, campaigns, cancelRequests, lapser, costs, proposals, jobs, events } =
      this.#deps;
    const page = project.pageStatus === 'open' ? closePage(project, at) : {};
    await projects.update({ ...transition(project, 'cancel', at), ...page });
    await campaigns.update(projectCancelledCampaign(campaign, request?.decidedBy ?? null, at));
    await proposals.cancelOpen(project.id, actor, 'project_cancelled');
    if (request === null) await lapser.lapseOpen(project.id, actor, 'project_cancelled');
    else await cancelRequests.update(request);
    await costs.lapse(project.id, actor, 'project_cancelled');
    // Buyers' money was never spent either: every sale goes back, less Stripe's fee (#144).
    await jobs.enqueue(
      REFUND_SALES_QUEUE,
      { projectId: project.id },
      { key: `sales-refund:${project.id}` },
    );
    const recorded: NewEvent[] = [
      {
        type: 'project.cancelled',
        projectId: project.id,
        actor,
        audience: { kind: 'everyone' },
        payload: {
          campaignId: campaign.id,
          requestId: request?.id ?? null,
          by: request === null ? 'ship_by_rule' : 'members',
          shipBy,
        },
      },
    ];
    if (project.pageStatus === 'open') {
      recorded.push({
        type: 'project.page_closed',
        projectId: project.id,
        actor,
        audience: { kind: 'members' },
      });
    }
    await events.record(...recorded);
  }

  /** The request, locked. @throws NotFound `cancel_request_not_found` */
  async #locked(projectId: string, requestId: string): Promise<CancelRequest> {
    const request = await this.#deps.cancelRequests.get(projectId, requestId, { forUpdate: true });
    if (request === null) throw cancelRequestNotFound();
    return request;
  }

  /** Who works in the project now, owners and members, by their user ids. */
  async #working(projectId: string): Promise<string[]> {
    const members = await this.#deps.memberships.list(projectId);
    return members
      .filter(({ membership }) => inWorkspace(membership.role))
      .map(({ user }) => user.id);
  }

  async #view(request: CancelRequest): Promise<CancelRequestView> {
    if (request.status !== 'open') return { request, awaiting: [] };
    return { request, awaiting: awaiting(request, await this.#working(request.projectId)) };
  }
}
