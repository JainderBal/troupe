import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { PayoutAccountStatus } from '../../../domain/payout-accounts.js';
import { users } from './users.js';

/**
 * Payout accounts (#37): each person's Stripe connected account, which Troupe pays them through.
 * Only Stripe's account id and what it says of the account are kept: the member's bank and
 * identity details stay on Stripe's pages. People are anonymized, never deleted, so the key to
 * the user doesn't cascade.
 */
export const payoutAccounts = pgTable(
  'payout_accounts',
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id),
    stripeAccountId: text().notNull(),
    country: text().notNull(),
    status: text().$type<PayoutAccountStatus>().notNull(),
    transfersActive: boolean().notNull(),
    payoutsEnabled: boolean().notNull(),
    detailsSubmitted: boolean().notNull(),
    requirementsDue: text().array().notNull(),
    disabledReason: text(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('payout_accounts_stripe_account_id_key').on(table.stripeAccountId),
    check(
      'payout_accounts_stripe_account_id_check',
      sql`${table.stripeAccountId} ~ '^acct_[A-Za-z0-9]+$'`,
    ),
    check('payout_accounts_country_check', sql`${table.country} ~ '^[A-Z]{2}$'`),
    check(
      'payout_accounts_status_check',
      sql`${table.status} in ('onboarding', 'restricted', 'enabled', 'disabled')`,
    ),
    // An account is enabled only while transfers to it are active.
    check(
      'payout_accounts_enabled_check',
      sql`${table.status} <> 'enabled' or ${table.transfersActive}`,
    ),
    check('payout_accounts_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
