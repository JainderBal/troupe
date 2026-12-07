import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { InvitationStatus } from '../../../domain/invitations.js';
import { projects } from './projects.js';
import { users } from './users.js';

const OPEN = sql.raw(`status in ('suggested', 'pending')`);

/**
 * Invitations (#15). One open (suggested or pending) invitation per invitee and project, by user
 * and by address. Only the hash of an email link's token is stored.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    inviteeUserId: uuid().references(() => users.id),
    inviteeEmail: text(),
    invitedBy: uuid()
      .notNull()
      .references(() => users.id),
    approvedBy: uuid().references(() => users.id),
    status: text().$type<InvitationStatus>().notNull(),
    tokenHash: text().unique('invitations_token_hash_key'),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    respondedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    uniqueIndex('invitations_open_user_key')
      .on(table.projectId, table.inviteeUserId)
      .where(sql`${OPEN} and ${table.inviteeUserId} is not null`),
    uniqueIndex('invitations_open_email_key')
      .on(table.projectId, table.inviteeEmail)
      .where(sql`${OPEN} and ${table.inviteeEmail} is not null`),
    index('invitations_project_idx').on(table.projectId, table.id),
    index('invitations_invitee_idx').on(table.inviteeUserId, table.status),
    index('invitations_open_expiry_idx').on(table.expiresAt).where(OPEN),
    check(
      'invitations_status_check',
      sql`${table.status} in ('suggested', 'pending', 'accepted', 'declined', 'revoked', 'expired')`,
    ),
    check(
      'invitations_invitee_check',
      sql`${table.inviteeUserId} is not null or ${table.inviteeEmail} is not null`,
    ),
  ],
);
