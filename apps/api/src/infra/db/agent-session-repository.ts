import { and, asc, desc, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import type { AgentSession } from '../../domain/agent-sessions.js';
import type {
  AgentSessionQuery,
  AgentSessionRepository,
  OpenSessionQuery,
} from '../../repositories/agent-sessions.js';
import { agentSessions } from './schema/agent-sessions.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresAgentSessionRepository implements AgentSessionRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(session: AgentSession): Promise<boolean> {
    const inserted = await this.#uow
      .executor()
      .insert(agentSessions)
      .values(session)
      .onConflictDoNothing({
        target: [agentSessions.userId, agentSessions.taskId],
        where: sql`finished_at is null`,
      })
      .returning({ id: agentSessions.id });
    return inserted.length === 1;
  }

  findOpenForUpdate(query: OpenSessionQuery): Promise<AgentSession[]> {
    const { userId, taskId, projectId, seenAfter } = query;
    const conditions: SQL[] = [eq(agentSessions.userId, userId), isNull(agentSessions.finishedAt)];
    if (taskId !== undefined) conditions.push(eq(agentSessions.taskId, taskId));
    if (projectId !== undefined) conditions.push(eq(agentSessions.projectId, projectId));
    if (seenAfter !== undefined) conditions.push(gt(agentSessions.lastSeenAt, seenAfter));
    return (
      this.#uow
        .executor()
        .select()
        .from(agentSessions)
        .where(and(...conditions))
        // Locked in one order, so two calls of the same person never deadlock.
        .orderBy(asc(agentSessions.id))
        .for('update')
    );
  }

  async update(session: AgentSession): Promise<void> {
    const { lastSeenAt, finishedAt, toolCallCount, lastTool } = session;
    const updated = await this.#uow
      .executor()
      .update(agentSessions)
      .set({ lastSeenAt, finishedAt, toolCallCount, lastTool })
      .where(eq(agentSessions.id, session.id))
      .returning({ id: agentSessions.id });
    if (updated.length !== 1) throw new Error(`Agent session ${session.id} is not stored.`);
  }

  list(projectId: string, query: AgentSessionQuery): Promise<AgentSession[]> {
    const { before, limit } = query;
    const conditions: SQL[] = [eq(agentSessions.projectId, projectId)];
    if (before !== null) {
      conditions.push(
        sql`(${agentSessions.lastSeenAt}, ${agentSessions.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(agentSessions)
      .where(and(...conditions))
      .orderBy(desc(agentSessions.lastSeenAt), desc(agentSessions.id))
      .limit(limit + 1);
  }
}
