import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { SocialPlatform } from '../../../domain/profiles.js';
import { DEFAULT_TIMEZONE } from '../../../domain/users.js';
import { versionColumn } from '../columns.js';

/**
 * Users (#10): Troupe's own record of each person who signed in, keyed by Clerk's user id. Rows
 * are never deleted: a deleted account is anonymized (#11) so history keeps pointing at it. The
 * profile (#12) lives here too: handle, bio, niches and time zone.
 */
export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey(),
    clerkUserId: text().notNull().unique('users_clerk_user_id_key'),
    email: text(),
    emailVerified: boolean().notNull().default(false),
    displayName: text().notNull(),
    displayNameChosen: boolean().notNull().default(false),
    handle: text(),
    avatarUrl: text(),
    bio: text(),
    niches: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    timezone: text().notNull().default(DEFAULT_TIMEZONE),
    deletedAt: timestamp({ withTimezone: true }),
    clerkUpdatedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    // Handles are stored in lowercase; the index makes `Ada` and `ada` one handle regardless.
    uniqueIndex('users_handle_key').on(sql`lower(${table.handle})`),
    // Creator search matches anywhere in the handle or name (pg_trgm, created by the migration).
    index('users_handle_trgm_idx')
      .using('gin', sql`${table.handle} gin_trgm_ops`)
      .where(sql`${table.deletedAt} is null and ${table.handle} is not null`),
    index('users_display_name_trgm_idx')
      .using('gin', sql`lower(${table.displayName}) gin_trgm_ops`)
      .where(sql`${table.deletedAt} is null and ${table.handle} is not null`),
  ],
);

/** A creator's profile links (#12), in the order they show. */
export const socialLinks = pgTable(
  'social_links',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    position: integer().notNull(),
    platform: text().$type<SocialPlatform>().notNull(),
    url: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.position] })],
);
