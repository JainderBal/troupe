import type { Agreement } from '../domain/agreements.js';
import type { Project, Role } from '../domain/projects.js';
import type { Task, TaskStatus } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { MemberListing, MembershipRepository } from '../repositories/projects.js';
import type { TaskRepository } from '../repositories/tasks.js';
import type { Authz } from './authz.js';

/** The open tasks with a due date a project's context lists. */
export const CONTEXT_DUE_TASKS = 10;

export interface ProjectContextServiceDeps {
  readonly authz: Authz;
  readonly memberships: MembershipRepository;
  readonly agreements: AgreementRepository;
  readonly tasks: TaskRepository;
}

/** A project at a glance, for an agent starting work in it (#29). */
export interface ProjectContext {
  readonly project: Project;
  /** The actor's role in it. */
  readonly role: Role;
  /** Its current members. */
  readonly members: readonly MemberListing[];
  /** The agreement in force, or null before the terms are agreed. */
  readonly agreement: Agreement | null;
  /** How many tasks each column holds. */
  readonly board: Readonly<Record<TaskStatus, number>>;
  /** Its open tasks with a due date, soonest first: at most `CONTEXT_DUE_TASKS`. */
  readonly due: readonly Task[];
}

/** What a creator's Claude Code reads first about a project (#29): one call, the whole picture. */
export class ProjectContextService {
  readonly #deps: ProjectContextServiceDeps;

  constructor(deps: ProjectContextServiceDeps) {
    this.#deps = deps;
  }

  async context(actor: Actor, projectId: string): Promise<ProjectContext> {
    const { authz, memberships, agreements, tasks } = this.#deps;
    const { project, membership } = await authz.require(actor, projectId, 'project.read');
    const [members, agreement, board, due] = await Promise.all([
      memberships.list(projectId),
      agreements.current(projectId),
      tasks.countByStatus(projectId),
      tasks.listDue(projectId, CONTEXT_DUE_TASKS),
    ]);
    return { project, role: membership.role, members, agreement, board, due };
  }
}
