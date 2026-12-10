import { and, asc, count, desc, eq, inArray, isNull, lt, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Conflict, NotFound } from '../../domain/errors.js';
import type { Membership, Project } from '../../domain/projects.js';
import type {
  MemberListing,
  MemberProject,
  MemberProjectsQuery,
  MembershipRepository,
  ProjectRepository,
} from '../../repositories/projects.js';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';
import { projectMembers } from './schema/members.js';
import { projects } from './schema/projects.js';
import { users } from './schema/users.js';

/** Current memberships of the project: ended ones stay stored but are never found. */
function currentIn(projectId: string): SQL | undefined {
  return and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt));
}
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

  async getMany(ids: readonly string[]): Promise<Project[]> {
    if (ids.length === 0) return [];
    return this.#uow
      .executor()
      .select()
      .from(projects)
      .where(inArray(projects.id, [...new Set(ids)]));
  }

  async getByPageToken(token: string): Promise<Project | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(projects)
      .where(eq(projects.pageToken, token));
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
    const conditions: SQL[] = [eq(projectMembers.userId, userId), isNull(projectMembers.leftAt)];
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
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'project_members_project_user_key'
      ) {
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
      .where(and(currentIn(projectId), eq(projectMembers.userId, userId)));
    return row ?? null;
  }

  async getIncludingEnded(projectId: string, userId: string): Promise<Membership | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
    return row ?? null;
  }

  async getById(projectId: string, membershipId: string): Promise<Membership | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(projectMembers)
      .where(and(currentIn(projectId), eq(projectMembers.id, membershipId)));
    return row ?? null;
  }

  async getByRefCode(projectId: string, refCode: string): Promise<Membership | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(projectMembers)
      .where(and(currentIn(projectId), eq(projectMembers.refCode, refCode)));
    return row ?? null;
  }

  async update(membership: Membership): Promise<void> {
    const { id, ...changes } = membership;
    const updated = await this.#uow
      .executor()
      .update(projectMembers)
      .set(changes)
      .where(eq(projectMembers.id, id))
      .returning({ id: projectMembers.id });
    if (updated.length === 0) throw new NotFound('member_not_found', 'Member not found.');
  }

  async count(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ members: count() })
      .from(projectMembers)
      .where(currentIn(projectId));
    return row?.members ?? 0;
  }

  async countOwners(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ owners: count() })
      .from(projectMembers)
      .where(and(currentIn(projectId), eq(projectMembers.role, 'owner')));
    return row?.owners ?? 0;
  }

  async list(projectId: string): Promise<MemberListing[]> {
    return this.#uow
      .executor()
      .select({ membership: projectMembers, user: users })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(currentIn(projectId))
      .orderBy(asc(projectMembers.joinedAt), asc(projectMembers.id));
  }

  async listForUser(userId: string): Promise<Membership[]> {
    return this.#uow
      .executor()
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.userId, userId), isNull(projectMembers.leftAt)))
      .orderBy(asc(projectMembers.projectId));
  }

  async historyOf(userId: string): Promise<Membership[]> {
    return this.#uow
      .executor()
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.userId, userId))
      .orderBy(asc(projectMembers.joinedAt), asc(projectMembers.id));
  }

  async shareProject(userId: string, otherUserId: string): Promise<boolean> {
    const theirs = alias(projectMembers, 'theirs');
    const rows = await this.#uow
      .executor()
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .innerJoin(theirs, eq(theirs.projectId, projectMembers.projectId))
      .where(
        and(
          eq(projectMembers.userId, userId),
          isNull(projectMembers.leftAt),
          eq(theirs.userId, otherUserId),
          isNull(theirs.leftAt),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }
}
