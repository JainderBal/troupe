import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Currency } from '../../../domain/money.js';
import type { OfferStatus } from '../../../domain/offers.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Offers (#38, #144): what a project sells from its page. They go with their project, which is
 * only deleted while forming; people are anonymized, never deleted, so the key to users doesn't
 * cascade.
 */
export const offers = pgTable(
  'offers',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    status: text().$type<OfferStatus>().notNull(),
    title: text().notNull(),
    description: text(),
    priceCents: bigint({ mode: 'number' }).notNull(),
    thankYouUrl: text(),
    sourceKey: text(),
    /** The offer's `limit` (#147): `limit` is a keyword in SQL. */
    saleLimit: integer(),
    currency: text().$type<Currency>(),
    activatedAt: timestamp({ withTimezone: true }),
    archivedAt: timestamp({ withTimezone: true }),
    stripeProductId: text(),
    stripePriceId: text(),
    stripePriceCents: bigint({ mode: 'number' }),
    syncedVersion: integer(),
    version: integer().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    index('offers_project_id_created_at_id_idx').on(table.projectId, table.createdAt, table.id),
    check('offers_status_check', sql`${table.status} in ('draft', 'active', 'archived')`),
    check('offers_title_check', sql`char_length(${table.title}) between 1 and 120`),
    check('offers_description_check', sql`char_length(${table.description}) between 1 and 2000`),
    check('offers_price_check', sql`${table.priceCents} between 100 and 1000000`),
    check(
      'offers_thank_you_url_check',
      sql`${table.thankYouUrl} like 'https://%' and char_length(${table.thankYouUrl}) <= 500`,
    ),
    check('offers_source_key_check', sql`char_length(${table.sourceKey}) between 1 and 64`),
    check('offers_sale_limit_check', sql`${table.saleLimit} between 1 and 100000`),
    check('offers_currency_check', sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`),
    // Going on sale fixes its currency and its source, and an offer on sale went on sale.
    check(
      'offers_sale_check',
      sql`(${table.activatedAt} is null) = (${table.currency} is null)
        and (${table.activatedAt} is null or ${table.sourceKey} is not null)
        and (${table.status} <> 'active' or ${table.activatedAt} is not null)`,
    ),
    check(
      'offers_archived_check',
      sql`(${table.status} = 'archived') = (${table.archivedAt} is not null)`,
    ),
    // Stripe's product and price are made together, for a version the offer has had.
    check(
      'offers_stripe_check',
      sql`(${table.stripeProductId} is null) = (${table.stripePriceId} is null)
        and (${table.stripePriceId} is null) = (${table.stripePriceCents} is null)
        and (${table.stripePriceId} is null) = (${table.syncedVersion} is null)
        and (${table.stripeProductId} is null
          or ${table.stripeProductId} = 'troupe_offer_' || ${table.id}::text)
        and (${table.stripePriceId} is null or ${table.stripePriceId} ~ '^price_[A-Za-z0-9_]+$')
        and (${table.stripePriceCents} is null or ${table.stripePriceCents} between 100 and 1000000)
        and (${table.syncedVersion} is null or ${table.syncedVersion} between 1 and ${table.version})`,
    ),
    check('offers_version_check', sql`${table.version} >= 1`),
    check('offers_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
