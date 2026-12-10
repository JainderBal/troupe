import { assertReadyToActivate, transition } from '../domain/lifecycle.js';
import { inWorkspace } from '../domain/policies.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { CancelRequestLapser } from './cancel-request-lapser.js';
import type { CostLapser } from './cost-lapser.js';
import type { CreditGranter } from './credit-granter.js';
import type { EventRecorder } from './events.js';
import type { ProjectView } from './projects.js';
import type { ProposalCanceller } from './terms.js';

export interface LifecycleServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly agreements: AgreementRepository;
  readonly authz: Authz;
  readonly proposals: ProposalCanceller;
  readonly cancelRequests: Pick<CancelRequestLapser, 'lapseOpen'>;
  /** Open shared costs (#42) can't be approved once the project is done. */
  readonly costs: Pick<CostLapser, 'lapse'>;
  /** Everyone who made it gets a credit once it is done (#101). */
  readonly credits: Pick<CreditGranter, 'grant'>;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * The project lifecycle (#17): an owner activates a forming project and completes an active one.
 * Both take the project's row lock first, so they see the members and agreement as they are.
 */
export class LifecycleService {
  readonly #deps: LifecycleServiceDeps;

  constructor(deps: LifecycleServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Starts the work: the project becomes active under its current agreement.
   *
   * @throws InvalidState `project_active` once active, or `agreement_missing`
   * @throws Conflict `too_few_members` with fewer than two members
   */
  async activate(actor: Actor, projectId: string): Promise<ProjectView> {
    const { unitOfWork, authz, projects, memberships, agreements, events, clock, logger } =
      this.#deps;
    const view = await unitOfWork.run(async () => {
      const { project, membership } = await authz.require(actor, projectId, 'project.activate', {
        forUpdate: true,
      });
      const activated = transition(project, 'activate', clock.now());
      const agreement = await agreements.current(projectId);
      // Those who work in it: someone still joining (#94) doesn't count yet.
      const working = (await memberships.list(projectId)).filter(({ membership: member }) =>
        inWorkspace(member.role),
      );
      assertReadyToActivate(agreement, working.length);
      await projects.update(activated);
      await events.record({
        type: 'project.activated',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { agreementVersion: agreement.version },
      });
      return { project: activated, role: membership.role };
    });
    logger.info({ projectId }, 'project activated');
    return view;
  }

  /**
   * Ends the work: the project is done and read-only from now on. An open proposal can no longer
   * be agreed, so it is cancelled, an open request to cancel the project lapses (#99), and so do
   * open shared costs (#42); approved ones are still paid for and released. Everyone who made it
   * gets a credit (#101).
   *
   * @throws InvalidState `project_forming` before it is active
   */
  async complete(actor: Actor, projectId: string): Promise<ProjectView> {
    const { unitOfWork, authz, projects, proposals, cancelRequests, costs, credits, events } =
      this.#deps;
    const { clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      const { project, membership } = await authz.require(actor, projectId, 'project.complete', {
        forUpdate: true,
      });
      const completed = transition(project, 'complete', clock.now());
      await projects.update(completed);
      await proposals.cancelOpen(projectId, actor, 'project_completed');
      await cancelRequests.lapseOpen(projectId, actor, 'project_completed');
      await costs.lapse(projectId, actor, 'project_completed');
      await events.record({
        type: 'project.completed',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: {},
      });
      await credits.grant(completed, actor);
      return { project: completed, role: membership.role };
    });
    logger.info({ projectId }, 'project completed');
    return view;
  }
}
