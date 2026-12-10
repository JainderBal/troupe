import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Currency } from '../../../domain/money.js';
import type { SettleUpStatus } from '../../../domain/settle-ups.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Settle-ups (#100): what the receiver of a settled-up source declared for a month, and its
 * payment in. They go with their project, which is only deleted while forming; people are
 * anonymized, never deleted, so the key to users doesn't cascade.
 */
export const settleUps = pgTable(
  'settle_ups',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    sourceKey: text().notNull(),
    month: text().notNull(),
    amountCents: bigint({ mode: 'number' }).notNull(),
    currency: text().$type<Currency>().notNull(),
    links: text().array().notNull(),
    assetIds: uuid().array().notNull(),
    note: text(),
    status: text().$type<SettleUpStatus>().notNull(),
    declaredBy: uuid()
      .notNull()
      .references(() => users.id),
    declaredAt: timestamp({ withTimezone: true }).notNull(),
    payAttempts: integer().notNull(),
    checkoutSessionId: text(),
    checkoutExpiresAt: timestamp({ withTimezone: true }),
    paymentIntentId: text(),
    paidAt: timestamp({ withTimezone: true }),
    cancelledAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // Newest first, read backwards; and what a deleted project takes with it.
    index('settle_ups_project_id_declared_at_id_idx').on(
      table.projectId,
      table.declaredAt,
      table.id,
    ),
    index('settle_ups_project_id_source_key_month_idx').on(
      table.projectId,
      table.sourceKey,
      table.month,
    ),
    // One declaration of a source's month waits to be paid in at a time.
    uniqueIndex('settle_ups_open_key')
      .on(table.projectId, table.sourceKey, table.month)
      .where(sql`${table.status} = 'declared'`),
    check('settle_ups_status_check', sql`${table.status} in ('declared', 'paid', 'cancelled')`),
    check('settle_ups_source_key_check', sql`char_length(${table.sourceKey}) between 1 and 64`),
    check('settle_ups_month_check', sql`${table.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      'settle_ups_amount_check',
      sql`${table.amountCents} = 0 or ${table.amountCents} between 100 and 10000000`,
    ),
    check(
      'settle_ups_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check(
      'settle_ups_evidence_check',
      sql`cardinality(${table.links}) <= 5 and cardinality(${table.assetIds}) <= 5`,
    ),
    check('settle_ups_note_check', sql`char_length(${table.note}) between 1 and 2000`),
    check(
      'settle_ups_checkout_check',
      sql`${table.payAttempts} >= 0
        and (${table.checkoutSessionId} is null) = (${table.checkoutExpiresAt} is null)
        and (${table.checkoutSessionId} is null or ${table.checkoutSessionId} like 'cs_%')
        and (${table.paymentIntentId} is null or ${table.paymentIntentId} like 'pi_%')`,
    ),
    // Paid exactly when it has a time paid, by a payment unless nothing was declared; cancelled
    // exactly when it has a time cancelled. Nothing declared is paid at once, with no Checkout.
    check(
      'settle_ups_state_check',
      sql`(${table.status} = 'paid') = (${table.paidAt} is not null)
        and (${table.status} = 'cancelled') = (${table.cancelledAt} is not null)
        and (${table.paymentIntentId} is null or ${table.status} = 'paid')
        and (${table.status} <> 'paid' or ${table.amountCents} = 0
          or ${table.paymentIntentId} is not null)
        and (${table.amountCents} > 0 or (${table.status} = 'paid'
          and ${table.paymentIntentId} is null and ${table.checkoutSessionId} is null))`,
    ),
  ],
);

/** Which source's month its receiver was reminded to declare (#100): one reminder each. */
export const settleUpReminders = pgTable(
  'settle_up_reminders',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    sourceKey: text().notNull(),
    month: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    remindedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // Also what a deleted project takes with it.
    primaryKey({
      name: 'settle_up_reminders_pkey',
      columns: [table.projectId, table.sourceKey, table.month],
    }),
  ],
);
