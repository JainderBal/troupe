import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { StripeEventStatus } from '../../../domain/stripe-events.js';
import type { PaymentEndpoint } from '../../../ports/payments.js';

/**
 * Stripe events (#36): one row per event, by Stripe's id, inserted with the job that runs its
 * handlers. The payload stays as Stripe sent it until the event is purged.
 */
export const stripeEvents = pgTable(
  'stripe_events',
  {
    id: text().primaryKey(),
    endpoint: text().$type<PaymentEndpoint>().notNull(),
    type: text().notNull(),
    account: text(),
    payload: jsonb().$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    status: text().$type<StripeEventStatus>().notNull(),
    attempts: integer().notNull(),
    lastError: text(),
    processedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    index('stripe_events_processed_at_idx').on(table.processedAt),
    check('stripe_events_id_check', sql`${table.id} ~ '^evt_[A-Za-z0-9_]+$'`),
    check('stripe_events_endpoint_check', sql`${table.endpoint} in ('platform', 'connect')`),
    // A connected account's event names its account, and the platform's never does.
    check(
      'stripe_events_account_check',
      sql`(${table.account} is null) = (${table.endpoint} = 'platform')`,
    ),
    check('stripe_events_type_check', sql`char_length(${table.type}) between 1 and 255`),
    check(
      'stripe_events_status_check',
      sql`${table.status} in ('pending', 'processed', 'ignored', 'failed')`,
    ),
    check('stripe_events_attempts_check', sql`${table.attempts} >= 0`),
    check(
      'stripe_events_last_error_check',
      sql`char_length(${table.lastError}) between 1 and 1000`,
    ),
    check(
      'stripe_events_processed_check',
      sql`${table.status} not in ('processed', 'ignored') or ${table.processedAt} is not null`,
    ),
  ],
);
