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
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { projectMembers } from './members.js';
import { projects } from './projects.js';

/**
 * Visits to project pages (#92): how many on each day, in the project's time zone, through each
 * member's link, or through nobody's (`member_id` null).
 */
export const pageVisits = pgTable(
  'page_visits',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    day: date({ mode: 'string' }).notNull(),
    memberId: uuid().references(() => projectMembers.id, { onDelete: 'cascade' }),
    visits: integer().notNull(),
  },
  (table) => [
    // Nobody's visits are one count a day too, so nulls are not distinct here.
    unique('page_visits_key').on(table.projectId, table.day, table.memberId).nullsNotDistinct(),
    index('page_visits_member_idx').on(table.memberId),
    check('page_visits_visits_check', sql`${table.visits} > 0`),
  ],
);

/**
 * Who was counted on each page lately (#92), as keys made with the day's salt, so a visitor is
 * counted once an hour. The purge forgets them after the hour.
 */
export const pageVisitors = pgTable(
  'page_visitors',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    visitorKey: text().notNull(),
    countedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'page_visitors_pkey', columns: [table.projectId, table.visitorKey] }),
    // The purge, by when each was counted.
    index('page_visitors_counted_idx').on(table.countedAt),
  ],
);

/** The salt visitor keys are made with on each day (UTC), deleted once the day is over. */
export const pageVisitSalts = pgTable('page_visit_salts', {
  day: date({ mode: 'string' }).primaryKey(),
  salt: text().notNull(),
});
