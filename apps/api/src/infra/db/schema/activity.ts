import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Audience, EventChannel, EventPayload } from '../../../domain/events.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Each project's activity feed (#18): one row per project event, written by the activity
 * consumer. A row keeps its event's id, so a redelivered event adds nothing, and its event's
 * audience, which every read filters by.
 */
export const activities = pgTable(
  'activities',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    actorId: uuid()
      .notNull()
      .references(() => users.id),
    via: text().$type<EventChannel>().notNull(),
    objectKind: text(),
    objectId: uuid(),
    data: jsonb().$type<EventPayload>().notNull(),
    audienceKind: text().$type<Audience['kind']>().notNull(),
    /** The people a `users` audience names; null for the other kinds. */
    audienceUserIds: uuid().array(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // Ascending, read backwards for newest first (§23's Paging).
    index('activities_feed_idx').on(table.projectId, table.createdAt, table.id),
    check('activities_via_check', sql`${table.via} in ('web', 'claude_code', 'system')`),
    check(
      'activities_object_check',
      sql`(${table.objectKind} is null) = (${table.objectId} is null)`,
    ),
    check(
      'activities_audience_check',
      sql`(${table.audienceKind} in ('everyone', 'members', 'owners') and ${table.audienceUserIds} is null) or (${table.audienceKind} = 'users' and coalesce(cardinality(${table.audienceUserIds}), 0) > 0)`,
    ),
  ],
);
