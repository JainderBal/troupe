import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { BriefFacts, BriefKind, BriefWriterName } from '../../../domain/briefs.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Briefs (#31): what the project agent posted in a project's channel, kept as written. The facts
 * are the brief's own copy, as they were. The message is an id, like a proposal's source
 * messages; a quiet daily brief has none, as it is kept but not posted.
 */
export const briefs = pgTable(
  'briefs',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text().$type<BriefKind>().notNull(),
    day: date({ mode: 'string' }).notNull(),
    since: timestamp({ withTimezone: true }).notNull(),
    facts: jsonb().$type<BriefFacts>().notNull(),
    summary: text().notNull(),
    writer: text().$type<BriefWriterName>().notNull(),
    model: text(),
    messageId: uuid(),
    requestedBy: uuid().references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // One daily brief a project a day: the second writer to try keeps nothing.
    uniqueIndex('briefs_daily_idx')
      .on(table.projectId, table.day)
      .where(sql`${table.kind} = 'daily'`),
    // A project's briefs, newest first, read backwards.
    index('briefs_project_idx').on(table.projectId, table.createdAt, table.id),
    check('briefs_kind_check', sql`${table.kind} in ('daily', 'on_demand')`),
    check(
      'briefs_requested_check',
      sql`(${table.kind} = 'daily') = (${table.requestedBy} is null)`,
    ),
    check(
      'briefs_writer_check',
      sql`(${table.writer} = 'template' and ${table.model} is null)
        or (${table.writer} = 'claude' and ${table.model} is not null and ${table.model} <> '')`,
    ),
    check('briefs_summary_check', sql`${table.summary} <> ''`),
    check('briefs_since_check', sql`${table.since} <= ${table.createdAt}`),
  ],
);
