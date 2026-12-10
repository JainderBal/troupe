import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { DataExportStatus } from '../../../domain/data-exports.js';
import type { PrivacyRequestKind, PrivacyRequestStatus } from '../../../domain/privacy-requests.js';
import { users } from './users.js';

/**
 * Exports of a person's own data (#58): the archive is kept here, as Troupe keeps no files, until
 * a week after it is ready. People are anonymized, never deleted, so the key to users doesn't
 * cascade: a person's exports go with their account by the `user.deleted` event's consumer.
 */
export const dataExports = pgTable(
  'data_exports',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    status: text().$type<DataExportStatus>().notNull(),
    /** The archive, once ready: the JSON document as the person downloads it, byte for byte. */
    archive: text(),
    bytes: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    readyAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    // A person's exports, newest first.
    index('data_exports_user_idx').on(table.userId, table.createdAt),
    check('data_exports_status_check', sql`${table.status} in ('pending', 'ready')`),
    // Ready has all of it, pending none of it.
    check(
      'data_exports_ready_check',
      sql`(${table.status} = 'ready' and ${table.archive} is not null and ${table.bytes} is not null
        and ${table.readyAt} is not null and ${table.expiresAt} is not null)
        or (${table.status} = 'pending' and ${table.archive} is null and ${table.bytes} is null
        and ${table.readyAt} is null and ${table.expiresAt} is null)`,
    ),
    check('data_exports_bytes_check', sql`${table.bytes} >= 0`),
  ],
);

/**
 * Export and erasure requests from people with no account (#58), each confirmed by a link emailed
 * to the address. Only the token's hash is kept, and the address only until the request is done.
 */
export const privacyRequests = pgTable(
  'privacy_requests',
  {
    id: uuid().primaryKey(),
    kind: text().$type<PrivacyRequestKind>().notNull(),
    email: text(),
    tokenHash: text().notNull().unique(),
    status: text().$type<PrivacyRequestStatus>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    doneAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    // The sweep: requests by when they were made.
    index('privacy_requests_created_idx').on(table.createdAt),
    check('privacy_requests_kind_check', sql`${table.kind} in ('export', 'erase')`),
    check('privacy_requests_status_check', sql`${table.status} in ('pending', 'done')`),
    check(
      'privacy_requests_email_check',
      sql`(${table.status} = 'pending') = (${table.email} is not null)
        and (${table.email} is null or char_length(${table.email}) between 3 and 254)`,
    ),
    check(
      'privacy_requests_done_check',
      sql`(${table.status} = 'done') = (${table.doneAt} is not null)`,
    ),
    check('privacy_requests_token_hash_check', sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
);
