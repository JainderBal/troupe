import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { EventChannel, EventPayload } from '../../../domain/events.js';
import { SECURITY_EVENT_TYPES, type SecurityEventType } from '../../../domain/security-events.js';
import { users } from './users.js';

const TYPES = sql.raw(SECURITY_EVENT_TYPES.map((type) => `'${type}'`).join(', '));

/**
 * People's security logs (#57): one row per event, written by the security events consumer, in
 * the log of the person it concerns. A row keeps its event's id, so a redelivered event adds
 * nothing. People are anonymized, never deleted, so the keys to users don't cascade: a person's
 * log is deleted with their account (§13) by the `user.deleted` event's consumer. The project is
 * only an id: a forming project can be deleted, and the person's log still says what happened.
 */
export const securityEvents = pgTable(
  'security_events',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    type: text().$type<SecurityEventType>().notNull(),
    projectId: uuid(),
    actorId: uuid()
      .notNull()
      .references(() => users.id),
    via: text().$type<EventChannel>().notNull(),
    details: jsonb().$type<EventPayload>().notNull(),
    occurredAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // A person's log, newest first: read backwards (§23's Paging).
    index('security_events_user_idx').on(table.userId, table.occurredAt, table.id),
    check('security_events_type_check', sql`${table.type} in (${TYPES})`),
    check('security_events_via_check', sql`${table.via} in ('web', 'claude_code', 'system')`),
  ],
);
