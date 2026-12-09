import { desc, eq, lt } from 'drizzle-orm';
import type { AgentToolCall } from '../../domain/agent-calls.js';
import type { AgentToolCallRepository } from '../../repositories/agent-tool-calls.js';
import { agentToolCalls } from './schema/agent-tool-calls.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresAgentToolCallRepository implements AgentToolCallRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(call: AgentToolCall): Promise<void> {
    await this.#uow.executor().insert(agentToolCalls).values(call);
  }

  listForToken(tokenId: string, limit: number): Promise<AgentToolCall[]> {
    return this.#uow
      .executor()
      .select()
      .from(agentToolCalls)
      .where(eq(agentToolCalls.tokenId, tokenId))
      .orderBy(desc(agentToolCalls.createdAt), desc(agentToolCalls.id))
      .limit(limit);
  }

  async purgeBefore(before: Date): Promise<number> {
    const result = await this.#uow
      .executor()
      .delete(agentToolCalls)
      .where(lt(agentToolCalls.createdAt, before));
    return result.rowCount ?? 0;
  }
}
