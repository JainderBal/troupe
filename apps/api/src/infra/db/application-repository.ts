import { and, desc, eq, gt, isNull, lt, ne, type SQL, sql } from 'drizzle-orm';
import {
  type Application,
  applicationExists,
  applicationNotFound,
} from '../../domain/applications.js';
import type { TimePosition } from '../../domain/pagination.js';
import type {
  ApplicantQuery,
  ApplicationQuery,
  ApplicationRepository,
} from '../../repositories/applications.js';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';
import { applications } from './schema/applications.js';
import { projectMembers } from './schema/members.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type ApplicationRow = typeof applications.$inferSelect;

function toRow(application: Application): ApplicationRow {
  return {
    ...application,
    answers: [...application.answers],
    sampleLinks: [...application.sampleLinks],
  };
}

/** Before `before` in newest-first order: on the page after it. */
function olderThan(before: TimePosition): SQL {
  return sql`(${applications.createdAt}, ${applications.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`;
}

export class PostgresApplicationRepository implements ApplicationRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(application: Application): Promise<void> {
    try {
      await this.#uow.executor().insert(applications).values(toRow(application));
    } catch (error) {
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'applications_open_key'
      ) {
        throw applicationExists();
      }
      throw error;
    }
  }

  async get(id: string): Promise<Application | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(applications)
      .where(eq(applications.id, id));
    return row ?? null;
  }

  async update(application: Application): Promise<void> {
    const { id, ...changes } = toRow(application);
    const updated = await this.#uow
      .executor()
      .update(applications)
      .set(changes)
      .where(eq(applications.id, id))
      .returning({ id: applications.id });
    if (updated.length === 0) throw applicationNotFound();
  }

  async openOf(projectId: string, applicantId: string): Promise<Application | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(applications)
      .where(
        and(
          eq(applications.projectId, projectId),
          eq(applications.applicantId, applicantId),
          eq(applications.status, 'open'),
        ),
      );
    return row ?? null;
  }

  async list(projectId: string, query: ApplicationQuery): Promise<Application[]> {
    const { roleId, status, before, limit } = query;
    const conditions: SQL[] = [eq(applications.projectId, projectId)];
    if (roleId !== null) conditions.push(eq(applications.roleId, roleId));
    if (status !== null) conditions.push(eq(applications.status, status));
    if (before !== null) conditions.push(olderThan(before));
    return this.#uow
      .executor()
      .select()
      .from(applications)
      .where(and(...conditions))
      .orderBy(desc(applications.createdAt), desc(applications.id))
      .limit(limit + 1);
  }

  async listOf(applicantId: string, query: ApplicantQuery): Promise<Application[]> {
    const conditions: SQL[] = [eq(applications.applicantId, applicantId)];
    if (query.before !== null) conditions.push(olderThan(query.before));
    return this.#uow
      .executor()
      .select()
      .from(applications)
      .where(and(...conditions))
      .orderBy(desc(applications.createdAt), desc(applications.id))
      .limit(query.limit + 1);
  }

  async appliedSince(applicantId: string, since: Date): Promise<Date[]> {
    const rows = await this.#uow
      .executor()
      .select({ createdAt: applications.createdAt })
      .from(applications)
      .where(and(eq(applications.applicantId, applicantId), gt(applications.createdAt, since)));
    return rows.map(({ createdAt }) => createdAt);
  }

  async reviewing(ownerId: string, applicantId: string): Promise<boolean> {
    const [row] = await this.#uow
      .executor()
      .select({ id: applications.id })
      .from(applications)
      .innerJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, applications.projectId),
          eq(projectMembers.userId, ownerId),
          eq(projectMembers.role, 'owner'),
          isNull(projectMembers.leftAt),
        ),
      )
      .where(and(eq(applications.applicantId, applicantId), eq(applications.status, 'open')))
      .limit(1);
    return row !== undefined;
  }

  async countReferred(membershipId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: sql<number>`count(*)::int` })
      .from(applications)
      .where(eq(applications.referredBy, membershipId));
    return row?.count ?? 0;
  }

  /** The owners' notes and the files go with it, through their keys' cascades. */
  async purgeDecidedBefore(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(applications)
      .where(and(ne(applications.status, 'open'), lt(applications.decidedAt, before)));
    return purged.rowCount ?? 0;
  }
}
