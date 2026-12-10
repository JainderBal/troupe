import { and, desc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type { PageVisitCount } from '../../domain/public-pages.js';
import type { PageVisit, PageVisitRepository } from '../../repositories/page-visits.js';
import { pageVisitors, pageVisits, pageVisitSalts } from './schema/page-visits.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresPageVisitRepository implements PageVisitRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  /**
   * In the caller's unit, so the visitor and the count change together. The visitor's row is the
   * lock: a second visit at once waits for the first, then finds it counted.
   */
  async count(visit: PageVisit, since: Date): Promise<boolean> {
    const tx = this.#uow.transaction('PageVisitRepository.count');
    const counted = await tx
      .insert(pageVisitors)
      .values({ projectId: visit.projectId, visitorKey: visit.visitorKey, countedAt: visit.at })
      .onConflictDoUpdate({
        target: [pageVisitors.projectId, pageVisitors.visitorKey],
        set: { countedAt: visit.at },
        setWhere: lte(pageVisitors.countedAt, since),
      })
      .returning({ projectId: pageVisitors.projectId });
    if (counted.length === 0) return false;
    await tx
      .insert(pageVisits)
      .values({ projectId: visit.projectId, day: visit.day, memberId: visit.memberId, visits: 1 })
      .onConflictDoUpdate({
        target: [pageVisits.projectId, pageVisits.day, pageVisits.memberId],
        set: { visits: sql`${pageVisits.visits} + 1` },
      });
    return true;
  }

  async list(projectId: string, since: string): Promise<PageVisitCount[]> {
    return this.#uow
      .executor()
      .select({ day: pageVisits.day, memberId: pageVisits.memberId, visits: pageVisits.visits })
      .from(pageVisits)
      .where(and(eq(pageVisits.projectId, projectId), gte(pageVisits.day, since)))
      .orderBy(desc(pageVisits.day), sql`${pageVisits.memberId} asc nulls first`);
  }

  async memberTotal(projectId: string, memberId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ total: sql<number>`coalesce(sum(${pageVisits.visits}), 0)::int` })
      .from(pageVisits)
      .where(and(eq(pageVisits.projectId, projectId), eq(pageVisits.memberId, memberId)));
    return row?.total ?? 0;
  }

  async salt(day: string, candidate: string): Promise<string> {
    const db = this.#uow.executor();
    await db.insert(pageVisitSalts).values({ day, salt: candidate }).onConflictDoNothing();
    const [row] = await db
      .select({ salt: pageVisitSalts.salt })
      .from(pageVisitSalts)
      .where(eq(pageVisitSalts.day, day));
    if (!row) throw new Error(`No visit salt for ${day} after inserting one.`);
    return row.salt;
  }

  async purgeVisitors(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(pageVisitors)
      .where(lt(pageVisitors.countedAt, before));
    return purged.rowCount ?? 0;
  }

  async purgeSalts(day: string): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(pageVisitSalts)
      .where(lt(pageVisitSalts.day, day));
    return purged.rowCount ?? 0;
  }
}
