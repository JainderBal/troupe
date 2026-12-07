import { and, count, desc, eq, lt, type SQL } from 'drizzle-orm';
import { Conflict, NotFound } from '../../domain/errors.js';
import type { Membership, Project } from '../../domain/projects.js';
import type {
  MemberProject,
  MemberProjectsQuery,
  MembershipRepository,
  ProjectRepository,
} from '../../repositories/projects.js';
import { SQLSTATE, sqlStateOf } from './errors.js';
import { projectMembers, projects } from './schema/projects.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresProjectRepository implements ProjectRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(project: Project): Promise<void> {
    await this.#uow.executor().insert(projects).values(project);
  }

  async get(id: string): Promise<Project | null> {
    const [row] = await this.#uow.executor().select().from(projects).where(eq(projects.id, id));
    return row ?? null;
  }

  async getForUpdate(id: string): Promise<Project | null> {
    const [row] = await this.#uow
      .transaction('ProjectRepository.getForUpdate')
      .select()
      .from(projects)
      .where(eq(projects.id, id))
      .for('update');
    return row ?? null;
  }

  async update(project: Project): Promise<void> {
    const { id, ...changes } = project;
    const updated = await this.#uow
      .executor()
      .update(projects)
      .set(changes)
      .where(eq(projects.id, id))
      .returning({ id: projects.id });
    if (updated.length === 0) throw new NotFound('project_not_found', 'Project not found.');
  }

  async delete(id: string): Promise<void> {
    // Memberships go with the project (on delete cascade).
    await this.#uow.executor().delete(projects).where(eq(projects.id, id));
  }

  async listForMember(userId: string, query: MemberProjectsQuery): Promise<MemberProject[]> {
    const conditions: SQL[] = [eq(projectMembers.userId, userId)];
    if (query.status !== null) conditions.push(eq(projects.status, query.status));
    if (query.after !== null) conditions.push(lt(projects.id, query.after));
    return this.#uow
      .executor()
      .select({ project: projects, role: projectMembers.role })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(and(...conditions))
      .orderBy(desc(projects.id))
      .limit(query.limit + 1);
  }
}

export class PostgresMembershipRepository implements MembershipRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(membership: Membership): Promise<void> {
    try {
      await this.#uow.executor().insert(projectMembers).values(membership);
    } catch (error) {
      if (sqlStateOf(error) === SQLSTATE.uniqueViolation) {
        throw new Conflict('membership_exists', 'This user is already a member of the project.');
      }
      throw error;
    }
  }

  async get(projectId: string, userId: string): Promise<Membership | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
    return row ?? null;
  }

  async count(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ members: count() })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    return row?.members ?? 0;
  }
}
