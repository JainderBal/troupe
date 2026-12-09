import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import type { TaskProposal } from '../../domain/task-proposals.js';
import {
  taskProposalNotFound,
  type TaskProposalQuery,
  type TaskProposalRepository,
} from '../../repositories/task-proposals.js';
import { taskProposals } from './schema/task-proposals.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresTaskProposalRepository implements TaskProposalRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(proposal: TaskProposal): Promise<void> {
    await this.#uow
      .executor()
      .insert(taskProposals)
      .values({ ...proposal, sourceMessageIds: [...proposal.sourceMessageIds] });
  }

  async get(projectId: string, id: string): Promise<TaskProposal | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(taskProposals)
      .where(and(eq(taskProposals.projectId, projectId), eq(taskProposals.id, id)));
    return row ?? null;
  }

  async update(proposal: TaskProposal): Promise<void> {
    const { id, projectId, ...fields } = proposal;
    const updated = await this.#uow
      .executor()
      .update(taskProposals)
      .set({ ...fields, sourceMessageIds: [...fields.sourceMessageIds] })
      .where(and(eq(taskProposals.projectId, projectId), eq(taskProposals.id, id)))
      .returning({ id: taskProposals.id });
    if (updated.length === 0) throw taskProposalNotFound();
  }

  list(projectId: string, query: TaskProposalQuery): Promise<TaskProposal[]> {
    const { status, before, limit } = query;
    const conditions: SQL[] = [eq(taskProposals.projectId, projectId)];
    if (status !== null) conditions.push(eq(taskProposals.status, status));
    if (before !== null) {
      conditions.push(
        sql`(${taskProposals.createdAt}, ${taskProposals.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(taskProposals)
      .where(and(...conditions))
      .orderBy(desc(taskProposals.createdAt), desc(taskProposals.id))
      .limit(limit + 1);
  }
  async countPending(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: sql<number>`count(*)::int` })
      .from(taskProposals)
      .where(and(eq(taskProposals.projectId, projectId), eq(taskProposals.status, 'pending')));
    return row?.count ?? 0;
  }
}
