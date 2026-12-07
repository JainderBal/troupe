import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { TaskKind, TaskPriority, TaskStatus } from '../../../domain/tasks.js';
import { versionColumn } from '../columns.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Text that sorts byte by byte whatever the database's default collation is: ranks
 * (`domain/ranks.ts`) put a column in order only when compared that way.
 */
const byteOrderedText = customType<{ data: string }>({
  dataType: () => 'text collate "C"',
});

/**
 * The board (#19): each project's tasks. A task's rank orders it within its status's column, and
 * it has a blocked reason exactly while it is blocked.
 */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    description: text(),
    kind: text().$type<TaskKind>().notNull(),
    assigneeId: uuid().references(() => users.id),
    dueDate: date({ mode: 'string' }),
    status: text().$type<TaskStatus>().notNull(),
    blockedReason: text(),
    priority: text().$type<TaskPriority>().notNull(),
    labels: text().array().notNull(),
    rank: byteOrderedText().notNull(),
    deliverableKey: text(),
    requiresReview: boolean().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    // A column of the board, in order: listing it, and finding the ranks around a move.
    index('tasks_column_idx').on(table.projectId, table.status, table.rank, table.id),
    // Each person's tasks across their projects.
    index('tasks_assignee_idx').on(table.assigneeId),
    check('tasks_kind_check', sql`${table.kind} in ('work', 'ops')`),
    check(
      'tasks_status_check',
      sql`${table.status} in ('todo', 'in_progress', 'blocked', 'in_review', 'done')`,
    ),
    check('tasks_priority_check', sql`${table.priority} in ('low', 'normal', 'high', 'urgent')`),
    check(
      'tasks_blocked_check',
      sql`(${table.status} = 'blocked') = (${table.blockedReason} is not null)`,
    ),
    check('tasks_rank_check', sql`${table.rank} ~ '^[0-9a-z]*[1-9a-z]$'`),
    check('tasks_version_check', sql`${table.version} >= 1`),
  ],
);
