import type { AgentToolCall } from '../../domain/agent-calls.js';
import type { AgentToolCallRepository } from '../agent-tool-calls.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** The table's name, for the tokens whose deletion takes their calls with them. */
export const AGENT_TOOL_CALLS = 'agent_tool_calls';

/** Newest first; ties by id, highest first, as Postgres orders them. */
function newestFirst(a: AgentToolCall, b: AgentToolCall): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export class MemoryAgentToolCallRepository implements AgentToolCallRepository {
  readonly #rows: MemoryTable<AgentToolCall>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, AGENT_TOOL_CALLS);
  }

  insert(call: AgentToolCall): Promise<void> {
    this.#rows.insert(call);
    return Promise.resolve();
  }

  listForToken(tokenId: string, limit: number): Promise<AgentToolCall[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.tokenId === tokenId)
        .sort(newestFirst)
        .slice(0, limit),
    );
  }

  purgeBefore(before: Date): Promise<number> {
    let deleted = 0;
    for (const row of this.#rows.all()) {
      if (row.createdAt.getTime() < before.getTime()) {
        this.#rows.delete(row.id);
        deleted += 1;
      }
    }
    return Promise.resolve(deleted);
  }
}
