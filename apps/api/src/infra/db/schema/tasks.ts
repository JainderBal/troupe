import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { TaskKind, TaskPriority, TaskStatus } from '../../../domain/tasks.js';
import { byteOrderedText, versionColumn } from '../columns.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * The board (#19): each project's tasks. A task's rank orders it within its status's column, and
 * it has a blocked reason exactly while it is blocked, and a done time exactly while it is done.
 */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // `T-<number>` (#28): unique in its project, given by `task_counters`.
    number: integer().notNull(),
    title: text().notNull(),
    description: text(),
    kind: text().$type<TaskKind>().notNull(),
    assigneeId: uuid().references(() => users.id),
    dueDate: date({ mode: 'string' }),
    status: text().$type<TaskStatus>().notNull(),
    blockedReason: text(),
    doneAt: timestamp({ withTimezone: true }),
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
    // What ops details and checklist items reference, so they stay in their task's project.
    unique('tasks_scope_key').on(table.projectId, table.id),
    // A task by its reference, in a project or across a person's projects (#28).
    uniqueIndex('tasks_number_idx').on(table.projectId, table.number),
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
    check('tasks_done_check', sql`(${table.status} = 'done') = (${table.doneAt} is not null)`),
    check('tasks_rank_check', sql`${table.rank} ~ '^[0-9a-z]*[1-9a-z]$'`),
    check('tasks_version_check', sql`${table.version} >= 1`),
    check('tasks_number_check', sql`${table.number} >= 1`),
  ],
);

/**
 * Each project's last task number (#28), so a number is never given twice, not even after its
 * task is deleted: `T-12` keeps meaning the task people called that.
 */
export const taskCounters = pgTable(
  'task_counters',
  {
    projectId: uuid()
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    lastNumber: integer().notNull(),
  },
  (table) => [check('task_counters_last_number_check', sql`${table.lastNumber} >= 1`)],
);
