import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { CancelRequestStatus, LapseReason } from '../../../domain/cancel-requests.js';
import { versionColumn } from '../columns.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Requests to cancel a funded project (#99), going with their project. Every one is kept, as the
 * record of who asked, why, and how it ended.
 */
export const cancelRequests = pgTable(
  'cancel_requests',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    requestedBy: uuid()
      .notNull()
      .references(() => users.id),
    reason: text().notNull(),
    status: text().$type<CancelRequestStatus>().notNull(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: timestamp({ withTimezone: true }),
    lapseReason: text().$type<LapseReason>(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    // One open request per project: asking again waits for this one to end.
    uniqueIndex('cancel_requests_open_key')
      .on(table.projectId)
      .where(sql`${table.status} = 'open'`),
    // A project's requests, newest first (read backwards), and the cascade from it.
    index('cancel_requests_project_idx').on(table.projectId, table.createdAt, table.id),
    check(
      'cancel_requests_status_check',
      sql`${table.status} in ('open', 'approved', 'declined', 'withdrawn', 'lapsed')`,
    ),
    check('cancel_requests_reason_check', sql`char_length(${table.reason}) between 1 and 2000`),
    // Open until someone ends it, or it lapses, which no one does; withdrawn by who asked.
    check(
      'cancel_requests_decided_check',
      sql`(${table.status} = 'open') = (${table.decidedAt} is null)
        and (${table.status} in ('open', 'lapsed')) = (${table.decidedBy} is null)
        and (${table.status} <> 'withdrawn' or ${table.decidedBy} = ${table.requestedBy})`,
    ),
    check(
      'cancel_requests_lapse_check',
      sql`(${table.status} = 'lapsed') = (${table.lapseReason} is not null)
        and (${table.lapseReason} is null or ${table.lapseReason} in ('member_joined',
          'member_left', 'project_completed', 'project_cancelled'))`,
    ),
    check('cancel_requests_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);

/** Who approved a cancel request, and when: never taken back, one each. */
export const cancelApprovals = pgTable(
  'cancel_approvals',
  {
    requestId: uuid()
      .notNull()
      .references(() => cancelRequests.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    approvedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'cancel_approvals_pkey', columns: [table.requestId, table.userId] }),
  ],
);

/**
 * The warnings sent before the 90-day rule cancels a funded project (#99): one per project, date
 * and number of days before it, so that each goes out once. A new release date makes a new date,
 * warned about again.
 */
export const shipByWarnings = pgTable(
  'ship_by_warnings',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The date the project ships by: 90 days after its release date. */
    shipBy: date({ mode: 'string' }).notNull(),
    /** How many days before it this warning was: 30 or 7. */
    days: integer().notNull(),
    /** The project's own date when it went out, in its time zone. */
    sentOn: date({ mode: 'string' }).notNull(),
    sentAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'ship_by_warnings_pkey',
      columns: [table.projectId, table.shipBy, table.days],
    }),
    check('ship_by_warnings_days_check', sql`${table.days} in (30, 7)`),
  ],
);
