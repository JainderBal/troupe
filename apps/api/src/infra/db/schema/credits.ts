import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Credits (#101): one per person and project they shipped. They go with their project, which is
 * only deleted while forming, so never once one has credits. People are anonymized, never
 * deleted, so the key to users doesn't cascade: their credits are deleted with their account
 * (§13) by the `user.deleted` event's consumer.
 */
export const credits = pgTable(
  'credits',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    projectTitle: text().notNull(),
    roleTitle: text().notNull(),
    releasedOn: date({ mode: 'string' }).notNull(),
    refCode: text().notNull(),
    hidden: boolean().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // One per person and project; it leads with the project, for its cascade.
    uniqueIndex('credits_project_user_key').on(table.projectId, table.userId),
    // A person's credits, latest release first: read backwards (§23).
    index('credits_user_released_on_idx').on(table.userId, table.releasedOn, table.id),
    check('credits_project_title_check', sql`char_length(${table.projectTitle}) between 1 and 120`),
    check('credits_role_title_check', sql`char_length(${table.roleTitle}) between 1 and 80`),
    check('credits_ref_code_check', sql`${table.refCode} ~ '^[2-9A-HJKMNP-TV-Z]{8}$'`),
    check('credits_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
