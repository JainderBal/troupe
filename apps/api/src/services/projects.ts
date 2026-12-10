import { Conflict, InvalidState, NotFound } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import { inWorkspace, type Permissions, permissionsOf } from '../domain/policies.js';
import {
  checkPitchChange,
  DRAFT_PAGE,
  parseNewProject,
  parseProjectChanges,
  pitchFingerprintText,
  type Project,
  type ProjectFields,
  type ProjectStatus,
  type Role,
} from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { assertVersion, FIRST_VERSION, nextVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { RefCodeGenerator } from '../ports/ref-codes.js';
import type { IncomeRepository } from '../repositories/ledger.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertWebActor, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import { pitchRecorded } from './pitch.js';

export interface ProjectServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  /** A project that has taken money keeps its records, so it can't be deleted (#39). */
  readonly income: IncomeRepository;
  readonly users: UserRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly refCodes: RefCodeGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A project as one member sees it: with their role in it. */
export interface ProjectView {
  readonly project: Project;
  readonly role: Role;
}

/**
 * A project as someone in it sees it: with its plan only for those who work in it (#94). Someone
 * joining reads the rest, and the plan once an agreement that names them is in force.
 */
export function projectView(project: Project, role: Role): ProjectView {
  return { project: inWorkspace(role) ? project : { ...project, plan: null }, role };
}

/** What the actor may do in a project. */
export interface ProjectPermissions extends Permissions {
  readonly role: Role;
}

export type NewProjectInput = ProjectFields & { readonly title: string };

export interface ProjectListInput {
  /** Only projects in this state. */
  readonly status?: ProjectStatus;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** A list cursor's value: the id of the last project on the previous page. */
function projectCursor(values: readonly CursorValue[]): string {
  const [id] = values;
  if (values.length !== 1 || typeof id !== 'string' || !isUuid(id)) throw invalidCursor();
  return id;
}

/**
 * Projects (#13): creating one (its creator becomes its owner), reading, listing, changing and
 * deleting it, and what each member may do in it. Every call on a project goes through `Authz`.
 */
export class ProjectService {
  readonly #deps: ProjectServiceDeps;

  constructor(deps: ProjectServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Creates a forming project with the actor as its owner. The time zone defaults to the actor's.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws Validation `project_invalid` with field errors
   */
  async create(actor: Actor, input: NewProjectInput): Promise<ProjectView> {
    assertWebActor(actor);
    const fields = parseNewProject(input);
    const { unitOfWork, projects, memberships, users, events, ids, refCodes, clock, logger } =
      this.#deps;
    const view = await unitOfWork.run(async () => {
      const user = await users.get(actor.userId);
      if (user === null || user.deletedAt !== null) {
        throw new NotFound('user_not_found', 'This account no longer exists.');
      }
      const now = clock.now();
      const project: Project = {
        id: ids.next(),
        title: fields.title,
        description: fields.description ?? null,
        pitchVideoUrl: fields.pitchVideoUrl ?? null,
        plan: fields.plan ?? null,
        timezone: fields.timezone ?? user.timezone,
        status: 'forming',
        activatedAt: null,
        completedAt: null,
        cancelledAt: null,
        ...DRAFT_PAGE,
        createdBy: user.id,
        createdAt: now,
        updatedAt: now,
        version: FIRST_VERSION,
      };
      await projects.insert(project);
      await memberships.insert({
        id: ids.next(),
        projectId: project.id,
        userId: user.id,
        role: 'owner',
        roleId: null,
        refCode: refCodes.next(),
        showOnPage: false,
        joinedAt: now,
        leftAt: null,
      });
      await events.record({
        type: 'project.created',
        projectId: project.id,
        actor,
        audience: { kind: 'everyone' },
        payload: { title: project.title },
      });
      return { project, role: 'owner' as const };
    });
    logger.info({ projectId: view.project.id }, 'project created');
    return view;
  }

  /**
   * The project, without its plan for someone still joining it (#94).
   *
   * @throws NotFound `project_not_found` unless the actor is in it
   */
  async get(actor: Actor, projectId: string): Promise<ProjectView> {
    const { project, membership } = await this.#deps.authz.require(
      actor,
      projectId,
      'project.read',
    );
    return projectView(project, membership.role);
  }

  /**
   * The actor's projects, newest first, without the plans of those they are still joining (#94);
   * for an agent token limited to one (#26), that one.
   */
  async list(actor: Actor, input: ProjectListInput = {}): Promise<Page<ProjectView>> {
    const page = pageRequest(input);
    if (actor.projectId !== undefined) {
      if (page.after !== null) return { items: [], nextCursor: null };
      const { projects, memberships } = this.#deps;
      const membership = await memberships.get(actor.projectId, actor.userId);
      const project = membership === null ? null : await projects.get(actor.projectId);
      const shown =
        membership !== null &&
        project !== null &&
        (input.status === undefined || input.status === null || project.status === input.status);
      return { items: shown ? [projectView(project, membership.role)] : [], nextCursor: null };
    }
    const rows = await this.#deps.projects.listForMember(actor.userId, {
      status: input.status ?? null,
      after: page.after === null ? null : projectCursor(page.after),
      limit: page.limit,
    });
    const views = rows.map(({ project, role }) => projectView(project, role));
    return toPage(views, page.limit, (view) => [view.project.id]);
  }

  /**
   * Changes the project's title, description, pitch video, plan or time zone, as of the version the
   * actor last loaded. While the page is open (#90), a change to what it pitches records a new
   * fingerprint, so the project's history shows every version that was public.
   *
   * @throws Validation `project_invalid` with field errors, before anything is loaded
   * @throws Validation `page_needs_description` for an open page's description taken away
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   * @throws PreconditionFailed `stale_version`
   */
  async update(
    actor: Actor,
    projectId: string,
    expectedVersion: number,
    input: ProjectFields,
  ): Promise<ProjectView> {
    const changes = parseProjectChanges(input);
    const fields = Object.keys(changes);
    const { unitOfWork, authz, projects, events, clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      const { project, membership } = await authz.require(actor, projectId, 'project.update', {
        forUpdate: true,
      });
      assertVersion(project.version, expectedVersion, 'project');
      checkPitchChange(project, changes);
      const updated: Project = {
        ...project,
        ...changes,
        updatedAt: clock.now(),
        version: nextVersion(project.version),
      };
      await projects.update(updated);
      const repitched =
        updated.pageStatus === 'open' &&
        pitchFingerprintText(updated) !== pitchFingerprintText(project);
      await events.record(
        {
          type: 'project.updated',
          projectId,
          actor,
          audience: { kind: 'everyone' },
          payload: { fields },
        },
        ...(repitched ? [pitchRecorded(updated, actor)] : []),
      );
      return { project: updated, role: membership.role };
    });
    logger.info({ projectId, fields }, 'project updated');
    return view;
  }

  /**
   * Deletes a project that never got going: still forming, with nobody in it but its owner, and
   * no money taken. Anything further along is completed instead (#17), so its history stays.
   *
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   * @throws InvalidState `project_not_forming` once the project is active
   * @throws Conflict `project_has_members` while anyone else is in it
   * @throws Conflict `project_has_income` once it has taken money (#39)
   */
  async delete(actor: Actor, projectId: string): Promise<void> {
    const { unitOfWork, authz, projects, memberships, income, events, logger } = this.#deps;
    await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'project.delete', {
        forUpdate: true,
      });
      if (project.status !== 'forming') {
        throw new InvalidState(
          'project_not_forming',
          'Only a project that is still forming can be deleted.',
          { details: { status: project.status } },
        );
      }
      const members = await memberships.count(projectId);
      if (members > 1) {
        throw new Conflict(
          'project_has_members',
          'Others are in this project. Remove them before deleting it.',
          { details: { members } },
        );
      }
      if (await income.exists(projectId)) {
        throw new Conflict(
          'project_has_income',
          "This project has taken money, which Troupe keeps a record of, so it can't be deleted.",
        );
      }
      await projects.delete(projectId);
      // The project is gone, so nobody is its member: tell the owner by name.
      await events.record({
        type: 'project.deleted',
        projectId,
        actor,
        audience: { kind: 'users', userIds: [actor.userId] },
        payload: { title: project.title },
      });
    });
    logger.info({ projectId }, 'project deleted');
  }

  /** What the actor may do in the project, for the web app to show or hide controls. */
  async permissions(actor: Actor, projectId: string): Promise<ProjectPermissions> {
    const { project, membership } = await this.#deps.authz.require(
      actor,
      projectId,
      'project.read',
    );
    const permissions = permissionsOf({
      actorId: actor.userId,
      via: actor.via,
      role: membership.role,
      status: project.status,
    });
    return { role: membership.role, ...permissions };
  }
}
