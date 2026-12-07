import { and, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Brief } from '../../domain/briefs.js';
import {
  type BriefQuery,
  type BriefRepository,
  briefNotFound,
  type DailyBriefCandidate,
} from '../../repositories/briefs.js';
import { briefs } from './schema/briefs.js';
import { projects } from './schema/projects.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresBriefRepository implements BriefRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(brief: Brief): Promise<boolean> {
    // Without a target, a clash on the id or on the day's daily brief both keep nothing.
    const inserted = await this.#uow
      .executor()
      .insert(briefs)
      .values(brief)
      .onConflictDoNothing()
      .returning({ id: briefs.id });
    return inserted.length === 1;
  }

  async setMessage(projectId: string, id: string, messageId: string): Promise<void> {
    const updated = await this.#uow
      .executor()
      .update(briefs)
      .set({ messageId })
      .where(and(eq(briefs.projectId, projectId), eq(briefs.id, id)))
      .returning({ id: briefs.id });
    if (updated.length === 0) throw briefNotFound();
  }

  async get(projectId: string, id: string): Promise<Brief | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(briefs)
      .where(and(eq(briefs.projectId, projectId), eq(briefs.id, id)));
    return row ?? null;
  }

  async findDaily(projectId: string, day: string): Promise<Brief | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(briefs)
      .where(and(eq(briefs.projectId, projectId), eq(briefs.kind, 'daily'), eq(briefs.day, day)));
    return row ?? null;
  }

  async latest(projectId: string): Promise<Brief | null> {
    const [row] = await this.list(projectId, { before: null, limit: 0 });
    return row ?? null;
  }

  list(projectId: string, query: BriefQuery): Promise<Brief[]> {
    const { before, limit } = query;
    const conditions: SQL[] = [eq(briefs.projectId, projectId)];
    if (before !== null) {
      conditions.push(
        sql`(${briefs.createdAt}, ${briefs.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(briefs)
      .where(and(...conditions))
      .orderBy(desc(briefs.createdAt), desc(briefs.id))
      .limit(limit + 1);
  }

  listDailyCandidates(): Promise<DailyBriefCandidate[]> {
    // One read of the daily index per project, for its newest day. Written out in full: in a
    // query on one table, Drizzle leaves column names unqualified, and `id` would be the brief's.
    const lastDailyDay = sql<string | null>`(
      select max(b.day)::text from briefs b
      where b.project_id = "projects"."id" and b.kind = 'daily')`;
    return this.#uow
      .executor()
      .select({ projectId: projects.id, timezone: projects.timezone, lastDailyDay })
      .from(projects)
      .where(inArray(projects.status, ['forming', 'active']))
      .orderBy(projects.id);
  }
}
