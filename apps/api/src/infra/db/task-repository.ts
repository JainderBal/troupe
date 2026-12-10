import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { titleKey } from '../../domain/task-proposals.js';
import { TASK_STATUSES, type Task, type TaskStatus, UNASSIGNED } from '../../domain/tasks.js';
import {
  type AssignedQuery,
  type AssignedTask,
  type BoardQuery,
  byBoardOrder,
  NO_DUE_DATE,
  type TaskRepository,
  taskNotFound,
} from '../../repositories/tasks.js';
import { projectMembers } from './schema/members.js';
import { projects } from './schema/projects.js';
import { taskCounters, tasks } from './schema/tasks.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** A task's due date for ordering someone's tasks: undated ones after every date. */
const dueKey = sql`coalesce(${tasks.dueDate}, ${NO_DUE_DATE}::date)`;

export class PostgresTaskRepository implements TaskRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async nextNumber(projectId: string): Promise<number> {
    // One statement: the first task's counter is made, later ones count on from it.
    const [row] = await this.#uow
      .executor()
      .insert(taskCounters)
      .values({ projectId, lastNumber: 1 })
      .onConflictDoUpdate({
        target: taskCounters.projectId,
        set: { lastNumber: sql`${taskCounters.lastNumber} + 1` },
      })
      .returning({ lastNumber: taskCounters.lastNumber });
    if (row === undefined) throw new Error('The task counter returned no row.');
    return row.lastNumber;
  }

  async insert(task: Task): Promise<void> {
    await this.#uow
      .executor()
      .insert(tasks)
      .values({ ...task, labels: [...task.labels] });
  }

  async get(projectId: string, id: string): Promise<Task | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), eq(tasks.id, id)));
    return row ?? null;
  }

  async getMany(projectId: string, ids: readonly string[]): Promise<Task[]> {
    if (ids.length === 0) return [];
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), inArray(tasks.id, [...new Set(ids)])));
  }

  async update(task: Task): Promise<void> {
    const { id, projectId, ...changes } = task;
    const updated = await this.#uow
      .executor()
      .update(tasks)
      .set({ ...changes, labels: [...changes.labels] })
      .where(and(eq(tasks.id, id), eq(tasks.projectId, projectId)))
      .returning({ id: tasks.id });
    if (updated.length === 0) throw taskNotFound();
  }

  async delete(projectId: string, id: string): Promise<void> {
    const deleted = await this.#uow
      .executor()
      .delete(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.projectId, projectId)))
      .returning({ id: tasks.id });
    if (deleted.length === 0) throw taskNotFound();
  }

  async list(projectId: string, query: BoardQuery): Promise<Task[]> {
    const { status, assignee, kind, label, dueBefore, after, limit } = query;
    const conditions: SQL[] = [eq(tasks.projectId, projectId)];
    if (status !== null) conditions.push(eq(tasks.status, status));
    if (assignee !== null) {
      conditions.push(
        assignee === UNASSIGNED ? isNull(tasks.assigneeId) : eq(tasks.assigneeId, assignee),
      );
    }
    if (kind !== null) conditions.push(eq(tasks.kind, kind));
    if (label !== null) conditions.push(sql`${label} = any(${tasks.labels})`);
    if (dueBefore !== null) conditions.push(lt(tasks.dueDate, dueBefore));
    if (after !== null) {
      // The rank column's own collation ("C") decides the comparison.
      conditions.push(sql`(${tasks.rank}, ${tasks.id}) > (${after.rank}, ${after.id}::uuid)`);
    }
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(and(...conditions))
      .orderBy(asc(tasks.rank), asc(tasks.id))
      .limit(limit + 1);
  }

  async lastRank(projectId: string, status: TaskStatus): Promise<string | null> {
    const [row] = await this.#uow
      .executor()
      .select({ rank: tasks.rank })
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), eq(tasks.status, status)))
      .orderBy(desc(tasks.rank))
      .limit(1);
    return row?.rank ?? null;
  }

  async nextRank(
    projectId: string,
    status: TaskStatus,
    after: string | null,
    excludeId: string,
  ): Promise<string | null> {
    const conditions: SQL[] = [
      eq(tasks.projectId, projectId),
      eq(tasks.status, status),
      ne(tasks.id, excludeId),
    ];
    if (after !== null) conditions.push(gt(tasks.rank, after));
    const [row] = await this.#uow
      .executor()
      .select({ rank: tasks.rank })
      .from(tasks)
      .where(and(...conditions))
      .orderBy(asc(tasks.rank))
      .limit(1);
    return row?.rank ?? null;
  }

  async listAssigned(userId: string, query: AssignedQuery): Promise<AssignedTask[]> {
    const { projectId, statuses, after, limit } = query;
    if (statuses.length === 0) return [];
    const conditions: SQL[] = [
      eq(tasks.assigneeId, userId),
      inArray(tasks.status, [...statuses]),
      ne(projects.status, 'done'),
    ];
    if (projectId !== null) conditions.push(eq(tasks.projectId, projectId));
    if (after !== null) {
      conditions.push(sql`(${dueKey}, ${tasks.id}) > (${after.dueDate}::date, ${after.id}::uuid)`);
    }
    return this.#uow
      .executor()
      .select({ task: tasks, projectTitle: projects.title })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .innerJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, tasks.projectId),
          eq(projectMembers.userId, userId),
          isNull(projectMembers.leftAt),
        ),
      )
      .where(and(...conditions))
      .orderBy(asc(dueKey), asc(tasks.id))
      .limit(limit + 1);
  }

  async assignedTo(userId: string): Promise<Task[]> {
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(eq(tasks.assigneeId, userId))
      .orderBy(asc(tasks.projectId), asc(tasks.number));
  }

  async getByNumber(projectId: string, number: number): Promise<Task | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), eq(tasks.number, number)));
    return row ?? null;
  }

  async listByNumber(userId: string, number: number): Promise<Task[]> {
    const rows = await this.#uow
      .executor()
      .select({ task: tasks })
      .from(tasks)
      .innerJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, tasks.projectId),
          eq(projectMembers.userId, userId),
          isNull(projectMembers.leftAt),
        ),
      )
      .where(eq(tasks.number, number))
      .orderBy(asc(tasks.projectId));
    return rows.map(({ task }) => task);
  }

  async listLinked(projectId: string, deliverableKeys: readonly string[]): Promise<Task[]> {
    if (deliverableKeys.length === 0) return [];
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(
        and(eq(tasks.projectId, projectId), inArray(tasks.deliverableKey, [...deliverableKeys])),
      )
      .orderBy(asc(tasks.rank), asc(tasks.id));
  }

  async findOpenByTitles(projectId: string, titles: readonly string[]): Promise<Task[]> {
    if (titles.length === 0) return [];
    const keys = [...new Set(titles.map(titleKey))];
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, projectId),
          ne(tasks.status, 'done'),
          inArray(sql`lower(${tasks.title})`, keys),
        ),
      )
      .orderBy(asc(tasks.rank), asc(tasks.id));
  }

  async countByStatus(projectId: string): Promise<Record<TaskStatus, number>> {
    const rows = await this.#uow
      .executor()
      .select({ status: tasks.status, count: sql<number>`count(*)::int` })
      .from(tasks)
      .where(eq(tasks.projectId, projectId))
      .groupBy(tasks.status);
    const counts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0])) as Record<
      TaskStatus,
      number
    >;
    for (const { status, count } of rows) counts[status] = count;
    return counts;
  }

  listDue(projectId: string, limit: number): Promise<Task[]> {
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(
        and(eq(tasks.projectId, projectId), ne(tasks.status, 'done'), isNotNull(tasks.dueDate)),
      )
      .orderBy(asc(tasks.dueDate), asc(tasks.number))
      .limit(limit);
  }

  listOpenAndDoneAfter(projectId: string, doneAfter: Date): Promise<Task[]> {
    return this.#uow
      .executor()
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, projectId),
          or(ne(tasks.status, 'done'), gt(tasks.doneAt, doneAfter)),
        ),
      )
      .orderBy(asc(tasks.number));
  }

  async unassign(projectId: string, userId: string, at: Date): Promise<Task[]> {
    const rows = await this.#uow
      .executor()
      .update(tasks)
      .set({ assigneeId: null, updatedAt: at, version: sql`${tasks.version} + 1` })
      .where(and(eq(tasks.projectId, projectId), eq(tasks.assigneeId, userId)))
      .returning();
    return rows.sort(byBoardOrder);
  }
}
