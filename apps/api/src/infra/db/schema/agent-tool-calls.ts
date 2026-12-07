import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AgentCallOutcome } from '../../../domain/agent-calls.js';
import { agentTokens } from './agent-tokens.js';
import { users } from './users.js';

/**
 * The audit of agents' tool calls (#27): no arguments or results, so nothing people wrote. A
 * token's calls go with it. The project is the one the call named, which may not exist, so it is
 * no foreign key.
 */
export const agentToolCalls = pgTable(
  'agent_tool_calls',
  {
    id: uuid().primaryKey(),
    tokenId: uuid()
      .notNull()
      .references(() => agentTokens.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    tool: text().notNull(),
    projectId: uuid(),
    outcome: text().$type<AgentCallOutcome>().notNull(),
    errorCode: text(),
    durationMs: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // A token's calls, newest first, read backwards (§23's Paging); and its cascade.
    index('agent_tool_calls_token_idx').on(table.tokenId, table.createdAt, table.id),
    // For the purge.
    index('agent_tool_calls_created_idx').on(table.createdAt),
    check('agent_tool_calls_tool_check', sql`${table.tool} ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'`),
    check('agent_tool_calls_outcome_check', sql`${table.outcome} in ('ok', 'error')`),
    check(
      'agent_tool_calls_error_check',
      sql`(${table.outcome} = 'error') = (${table.errorCode} is not null)`,
    ),
    check('agent_tool_calls_duration_check', sql`${table.durationMs} >= 0`),
  ],
);
