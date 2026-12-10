import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Audience, EventChannel, EventPayload } from '../../../domain/events.js';

/**
 * The transactional outbox (#8): one row per domain event, inserted in the same transaction as
 * the change it describes. `position` orders events by insert; the relay numbers them in their
 * streams (`sequenced_at`), hands them to consumers, then sets `relayed_at`. `trace_parent` is the
 * W3C `traceparent` of the request that recorded it, when traces are on, so the jobs delivering it
 * join that request's trace (#59).
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid().primaryKey(),
    position: bigserial({ mode: 'number' }).notNull().unique(),
    type: text().notNull(),
    projectId: uuid(),
    actorId: text().notNull(),
    via: text().$type<EventChannel>().notNull(),
    audience: jsonb().$type<Audience>().notNull(),
    payload: jsonb().$type<EventPayload>().notNull(),
    occurredAt: timestamp({ withTimezone: true }).notNull(),
    sequencedAt: timestamp({ withTimezone: true }),
    relayedAt: timestamp({ withTimezone: true }),
    traceParent: text(),
  },
  (table) => [
    index('outbox_events_pending_idx')
      .on(table.position)
      .where(sql`${table.relayedAt} is null`),
    index('outbox_events_relayed_at_idx').on(table.relayedAt),
    check('outbox_events_via_check', sql`${table.via} in ('web', 'claude_code', 'system')`),
    check(
      'outbox_events_trace_parent_check',
      sql`${table.traceParent} ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$'`,
    ),
  ],
);

/** The last number given out in each stream (`project:<id>`, `user:<id>`). Never deleted. */
export const outboxStreams = pgTable('outbox_streams', {
  stream: text().primaryKey(),
  lastSequence: bigint({ mode: 'number' }).notNull(),
});

/** Each event's number in each of its streams. */
export const outboxStreamEvents = pgTable(
  'outbox_stream_events',
  {
    stream: text().notNull(),
    sequence: bigint({ mode: 'number' }).notNull(),
    eventId: uuid()
      .notNull()
      .references(() => outboxEvents.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.stream, table.sequence] }),
    unique('outbox_stream_events_event_stream_key').on(table.eventId, table.stream),
  ],
);

/** One row per consumer and event it processed, written with the consumer's own changes. */
export const processedEvents = pgTable(
  'processed_events',
  {
    consumer: text().notNull(),
    eventId: uuid().notNull(),
    processedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.consumer, table.eventId] }),
    index('processed_events_processed_at_idx').on(table.processedAt),
  ],
);
