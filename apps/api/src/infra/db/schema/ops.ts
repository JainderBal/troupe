import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { OpsCategory } from '../../../domain/ops.js';
import { byteOrderedText, versionColumn } from '../columns.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Ops tasks' details (#20): a row for each task whose details someone set, going with the task.
 * The vendor's contact is four columns, all null for no vendor; its link is always https. The
 * row references its task by project and task together, which keeps it in its task's project and
 * deletes it with the task (and so with the project) through its primary key.
 */
export const opsDetails = pgTable(
  'ops_details',
  {
    taskId: uuid().primaryKey(),
    projectId: uuid().notNull(),
    category: text().$type<OpsCategory>(),
    vendorName: text(),
    vendorEmail: text(),
    vendorPhone: text(),
    vendorUrl: text(),
    budgetNote: text(),
    updatedBy: uuid()
      .notNull()
      .references(() => users.id),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'ops_details_task_fk',
      columns: [table.projectId, table.taskId],
      foreignColumns: [tasks.projectId, tasks.id],
    }).onDelete('cascade'),
    check(
      'ops_details_category_check',
      sql`${table.category} in ('venue', 'vendor', 'travel', 'equipment', 'permits', 'other')`,
    ),
    check('ops_details_vendor_url_check', sql`${table.vendorUrl} like 'https://%'`),
  ],
);

/**
 * Ops tasks' checklists (#20): each in rank order, going with its task. An item names who
 * checked it off and when exactly while it is done. Like the details, an item references its task
 * by project and task together, and goes with it through `checklist_items_task_idx`.
 */
export const checklistItems = pgTable(
  'checklist_items',
  {
    id: uuid().primaryKey(),
    projectId: uuid().notNull(),
    taskId: uuid().notNull(),
    text: text().notNull(),
    done: boolean().notNull(),
    doneBy: uuid().references(() => users.id),
    doneAt: timestamp({ withTimezone: true }),
    assigneeId: uuid().references(() => users.id),
    rank: byteOrderedText().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    // A task's checklist, in order, and the cascade from the task.
    index('checklist_items_task_idx').on(table.taskId, table.rank, table.id),
    // Each person's items, to unassign them when they leave a project.
    index('checklist_items_assignee_idx').on(table.assigneeId),
    foreignKey({
      name: 'checklist_items_task_fk',
      columns: [table.projectId, table.taskId],
      foreignColumns: [tasks.projectId, tasks.id],
    }).onDelete('cascade'),
    check(
      'checklist_items_done_check',
      sql`${table.done} = (${table.doneBy} is not null) and ${table.done} = (${table.doneAt} is not null)`,
    ),
    check('checklist_items_rank_check', sql`${table.rank} ~ '^[0-9a-z]*[1-9a-z]$'`),
    check('checklist_items_version_check', sql`${table.version} >= 1`),
  ],
);
