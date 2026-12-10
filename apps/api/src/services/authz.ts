import { type DomainError, Forbidden, InvalidState, NotFound } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import { type Action, decide, type OwnedResource, type Refusal } from '../domain/policies.js';
import type { Membership, Project } from '../domain/projects.js';
import { type Actor, reaches } from '../domain/users.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';

/** A project and the actor's place in it. */
export interface ProjectAccess {
  readonly project: Project;
  readonly membership: Membership;
}

export interface AccessOptions {
  /** Lock the project until the unit of work ends. Only inside `uow.run`. */
  readonly forUpdate?: boolean;
  /** What the action is on, for actions granted only on the actor's own resources. */
  readonly resource?: OwnedResource;
}

export interface AuthzDeps {
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
}

const AGENT_REFUSAL = 'Claude Code cannot do this. Do it yourself in the Troupe web app.';

/** The same answer for a project that does not exist and one the actor is not in. */
export function projectNotFound(): NotFound {
  return new NotFound('project_not_found', 'Project not found.');
}

function refusalError(action: Action, refusal: Refusal): DomainError {
  const options = { details: { action } };
  switch (refusal) {
    case 'agent':
      return new Forbidden('agent_not_allowed', AGENT_REFUSAL, options);
    case 'role':
      return new Forbidden(
        'not_allowed',
        'Your role in this project does not allow this.',
        options,
      );
    case 'done':
      return new InvalidState('project_done', 'This project is done, so it no longer changes.', {
        details: { action, status: 'done' },
      });
    case 'cancelled':
      return new InvalidState(
        'project_cancelled',
        'This project was cancelled, so it no longer changes.',
        { details: { action, status: 'cancelled' } },
      );
  }
}

/**
 * Refuses an agent (#26) a change outside any project, such as creating one: only the policy's
 * agent allowlist applies to agents, and it holds project actions only.
 *
 * @throws Forbidden `agent_not_allowed`
 */
export function assertWebActor(actor: Actor): void {
  if (actor.via !== 'web') throw new Forbidden('agent_not_allowed', AGENT_REFUSAL);
}

/**
 * Refuses an action the policy does not allow: 403 `agent_not_allowed` or `not_allowed`, or 409
 * `project_done` or `project_cancelled`.
 */
export function assertAllowed(
  actor: Actor,
  access: ProjectAccess,
  action: Action,
  resource?: OwnedResource,
): void {
  const decision = decide(
    action,
    {
      actorId: actor.userId,
      via: actor.via,
      role: access.membership.role,
      status: access.project.status,
    },
    resource,
  );
  if (!decision.allowed) throw refusalError(action, decision.refusal);
}

/**
 * Project access for every project-scoped service call (#13). Someone who is not a member gets the
 * same 404 as for a project that does not exist, so ids reveal nothing.
 */
export class Authz {
  readonly #deps: AuthzDeps;

  constructor(deps: AuthzDeps) {
    this.#deps = deps;
  }

  /**
   * The project and the actor's membership.
   *
   * @throws NotFound `project_not_found` when there is no such project, the actor is not in it,
   *   or the actor's agent token is limited to another project (#26)
   */
  async access(
    actor: Actor,
    projectId: string,
    options: Pick<AccessOptions, 'forUpdate'> = {},
  ): Promise<ProjectAccess> {
    const { projects, memberships } = this.#deps;
    if (!isUuid(projectId) || !reaches(actor, projectId)) throw projectNotFound();
    // Membership first: someone outside the project never waits on, or holds, its lock.
    const membership = await memberships.get(projectId, actor.userId);
    if (membership === null) throw projectNotFound();
    if (options.forUpdate !== true) {
      const project = await projects.get(projectId);
      if (project === null) throw projectNotFound();
      return { project, membership };
    }
    const project = await projects.getForUpdate(projectId);
    // Read again under the lock: the membership may have changed while this waited for it.
    const current = project === null ? null : await memberships.get(projectId, actor.userId);
    if (project === null || current === null) throw projectNotFound();
    return { project, membership: current };
  }

  /**
   * Like `access`, then checks that the actor may take the action.
   *
   * @throws NotFound `project_not_found`
   * @throws Forbidden `agent_not_allowed` or `not_allowed`
   * @throws InvalidState `project_done` for a change to a done project
   */
  async require(
    actor: Actor,
    projectId: string,
    action: Action,
    options: AccessOptions = {},
  ): Promise<ProjectAccess> {
    const access = await this.access(actor, projectId, options);
    assertAllowed(actor, access, action, options.resource);
    return access;
  }
}
