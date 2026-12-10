import type { AgentToolCall } from '../domain/agent-calls.js';
import type { ToolCallStats } from '../domain/system-status.js';

/** The audit of agents' tool calls (#27). Rows are written once and never changed. */
export interface AgentToolCallRepository {
  insert(call: AgentToolCall): Promise<void>;
  /** A token's calls, newest first, ties by id, at most `limit` of them. */
  listForToken(tokenId: string, limit: number): Promise<AgentToolCall[]>;
  /** Deletes the calls made before `before`, and returns how many. */
  purgeBefore(before: Date): Promise<number>;
  /** For the ops status (#59): the calls made at `since` or later, by tool, the most first. */
  statsSince(since: Date): Promise<ToolCallStats[]>;
}
