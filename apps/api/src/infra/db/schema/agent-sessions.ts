import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Agent sessions (#30): one person's Claude Code on one task, as its tool calls tell it. Only
 * when and how much, never what was said. They go with their task, and their project.
 */
export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
    finishedAt: timestamp({ withTimezone: true }),
    toolCallCount: integer().notNull(),
    lastTool: text().notNull(),
  },
  (table) => [
    // A project's sessions, last seen first, read backwards; and the project's cascade.
    index('agent_sessions_project_idx').on(table.projectId, table.lastSeenAt, table.id),
    // What a deleted task takes with it.
    index('agent_sessions_task_idx').on(table.taskId),
    // A person's open sessions, at most one on a task: what each of their calls counts towards.
    uniqueIndex('agent_sessions_open_key')
      .on(table.userId, table.taskId)
      .where(sql`${table.finishedAt} is null`),
    check('agent_sessions_count_check', sql`${table.toolCallCount} >= 1`),
    check('agent_sessions_tool_check', sql`${table.lastTool} ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'`),
    check('agent_sessions_seen_check', sql`${table.lastSeenAt} >= ${table.startedAt}`),
    check(
      'agent_sessions_finished_check',
      sql`${table.finishedAt} is null or ${table.finishedAt} = ${table.lastSeenAt}`,
    ),
  ],
);
