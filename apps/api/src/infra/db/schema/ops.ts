import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { OpsCategory } from '../../../domain/ops.js';
import { byteOrderedText, versionColumn } from '../columns.js';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Ops tasks' details (#20): a row for each task whose details someone set, going with the task.
 * The vendor's contact is four columns, all null for no vendor; its link is always https.
 */
export const opsDetails = pgTable(
  'ops_details',
  {
    taskId: uuid()
      .primaryKey()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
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
    check(
      'ops_details_category_check',
      sql`${table.category} in ('venue', 'vendor', 'travel', 'equipment', 'permits', 'other')`,
    ),
    check('ops_details_vendor_url_check', sql`${table.vendorUrl} like 'https://%'`),
  ],
);

/**
 * Ops tasks' checklists (#20): each in rank order, going with its task. An item names who
 * checked it off and when exactly while it is done.
 */
export const checklistItems = pgTable(
  'checklist_items',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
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
    // A task's checklist, in order.
    index('checklist_items_task_idx').on(table.taskId, table.rank, table.id),
    // Each person's items, to unassign them when they leave a project.
    index('checklist_items_assignee_idx').on(table.assigneeId),
    check(
      'checklist_items_done_check',
      sql`${table.done} = (${table.doneBy} is not null) and ${table.done} = (${table.doneAt} is not null)`,
    ),
    check('checklist_items_rank_check', sql`${table.rank} ~ '^[0-9a-z]*[1-9a-z]$'`),
    check('checklist_items_version_check', sql`${table.version} >= 1`),
  ],
);
