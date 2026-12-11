import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { PurchaseStatus } from '../../../domain/purchases.js';
import { offers } from './offers.js';
import { projects } from './projects.js';

/**
 * Purchases (#147): each Checkout a buyer opened for an offer, with how many they buy, which hold
 * the offer's limit while open and count as sold once paid. They go with their offer and its
 * project. No buyer's details: those stay with the sale's income (#39), for owners.
 */
export const purchases = pgTable(
  'purchases',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    offerId: uuid()
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    quantity: integer().notNull(),
    status: text().$type<PurchaseStatus>().notNull(),
    checkoutSessionId: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    paidAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // The tally reads a project's purchases; an offer's cascade finds its own.
    index('purchases_project_id_offer_id_idx').on(table.projectId, table.offerId),
    index('purchases_offer_id_idx').on(table.offerId),
    check('purchases_status_check', sql`${table.status} in ('open', 'paid', 'expired')`),
    check('purchases_quantity_check', sql`${table.quantity} between 1 and 10`),
    check(
      'purchases_checkout_session_id_check',
      sql`${table.checkoutSessionId} ~ '^cs_[A-Za-z0-9_]+$'`,
    ),
    // A purchase is paid through its Checkout, and paid exactly when it says when.
    check(
      'purchases_paid_check',
      sql`(${table.status} = 'paid') = (${table.paidAt} is not null)
        and (${table.status} <> 'paid' or ${table.checkoutSessionId} is not null)`,
    ),
    check('purchases_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
