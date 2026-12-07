import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.js';

/**
 * Stream tickets (#23): each opens one realtime stream, once, within seconds. Only the SHA-256 of
 * the ticket is kept, so the table holds nothing anyone could redeem.
 */
export const streamTickets = pgTable(
  'stream_tickets',
  {
    hash: text().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // For the purge of tickets nobody redeemed.
    index('stream_tickets_expires_at_idx').on(table.expiresAt),
    check('stream_tickets_lifetime_check', sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);
