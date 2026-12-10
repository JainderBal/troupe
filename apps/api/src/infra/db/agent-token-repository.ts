import { and, count, desc, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { AgentToken } from '../../domain/agent-tokens.js';
import type { AgentTokenRepository } from '../../repositories/agent-tokens.js';
import { agentTokens } from './schema/agent-tokens.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresAgentTokenRepository implements AgentTokenRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(token: AgentToken): Promise<boolean> {
    const inserted = await this.#uow
      .executor()
      .insert(agentTokens)
      .values(token)
      .onConflictDoNothing({ target: agentTokens.prefix })
      .returning({ id: agentTokens.id });
    return inserted.length === 1;
  }

  async getByPrefix(prefix: string): Promise<AgentToken | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(agentTokens)
      .where(eq(agentTokens.prefix, prefix));
    return row ?? null;
  }

  async get(userId: string, id: string): Promise<AgentToken | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(agentTokens)
      .where(and(eq(agentTokens.id, id), eq(agentTokens.userId, userId)));
    return row ?? null;
  }

  listForUser(userId: string): Promise<AgentToken[]> {
    return this.#uow
      .executor()
      .select()
      .from(agentTokens)
      .where(and(eq(agentTokens.userId, userId), isNull(agentTokens.revokedAt)))
      .orderBy(desc(agentTokens.createdAt), desc(agentTokens.id));
  }

  async countActive(userId: string, now: Date): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count() })
      .from(agentTokens)
      .where(
        and(
          eq(agentTokens.userId, userId),
          isNull(agentTokens.revokedAt),
          or(isNull(agentTokens.expiresAt), gt(agentTokens.expiresAt, now)),
        ),
      );
    return row?.count ?? 0;
  }

  async revoke(userId: string, id: string, at: Date): Promise<boolean> {
    const revoked = await this.#uow
      .executor()
      .update(agentTokens)
      .set({ revokedAt: at })
      .where(
        and(eq(agentTokens.id, id), eq(agentTokens.userId, userId), isNull(agentTokens.revokedAt)),
      )
      .returning({ id: agentTokens.id });
    return revoked.length === 1;
  }

  revokeForProject(projectId: string, userId: string, at: Date): Promise<AgentToken[]> {
    return this.#uow
      .executor()
      .update(agentTokens)
      .set({ revokedAt: at })
      .where(
        and(
          eq(agentTokens.projectId, projectId),
          eq(agentTokens.userId, userId),
          isNull(agentTokens.revokedAt),
        ),
      )
      .returning();
  }

  async deleteForUser(userId: string): Promise<number> {
    const result = await this.#uow
      .executor()
      .delete(agentTokens)
      .where(eq(agentTokens.userId, userId));
    return result.rowCount ?? 0;
  }

  async touch(id: string, at: Date, since: Date): Promise<void> {
    await this.#uow
      .executor()
      .update(agentTokens)
      .set({ lastUsedAt: at })
      .where(
        and(
          eq(agentTokens.id, id),
          or(isNull(agentTokens.lastUsedAt), lt(agentTokens.lastUsedAt, since)),
        ),
      );
  }

  async markFirstUse(id: string, at: Date): Promise<boolean> {
    const updated = await this.#uow
      .transaction('AgentTokenRepository.markFirstUse')
      .update(agentTokens)
      .set({ lastUsedAt: at })
      .where(and(eq(agentTokens.id, id), isNull(agentTokens.lastUsedAt)))
      .returning({ id: agentTokens.id });
    return updated.length === 1;
  }

  async purgeEndedBefore(before: Date): Promise<number> {
    const result = await this.#uow
      .executor()
      .delete(agentTokens)
      .where(
        or(
          and(isNotNull(agentTokens.revokedAt), lt(agentTokens.revokedAt, before)),
          and(isNotNull(agentTokens.expiresAt), lt(agentTokens.expiresAt, before)),
        ),
      );
    return result.rowCount ?? 0;
  }
}
