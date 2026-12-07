import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { DEFAULT_TIMEZONE } from '../../../domain/users.js';
import { versionColumn } from '../columns.js';

/**
 * Users (#10): Troupe's own record of each person who signed in, keyed by Clerk's user id. Rows
 * are never deleted: a deleted account is anonymized (#11) so history keeps pointing at it.
 */
export const users = pgTable('users', {
  id: uuid().primaryKey(),
  clerkUserId: text().notNull().unique('users_clerk_user_id_key'),
  email: text(),
  emailVerified: boolean().notNull().default(false),
  displayName: text().notNull(),
  handle: text(),
  avatarUrl: text(),
  timezone: text().notNull().default(DEFAULT_TIMEZONE),
  deletedAt: timestamp({ withTimezone: true }),
  clerkUpdatedAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull(),
  version: versionColumn(),
});
