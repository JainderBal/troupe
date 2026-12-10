import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { CampaignStatus, PledgeStatus } from '../../../domain/campaigns.js';
import type { Currency } from '../../../domain/money.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Campaigns (#97): at most one per project. A draft goes with a project deleted while forming;
 * a live campaign's project is active or done, and never deleted. People are anonymized, never
 * deleted, so the keys to users don't cascade.
 */
export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    status: text().$type<CampaignStatus>().notNull(),
    goalCents: bigint({ mode: 'number' }).notNull(),
    deadline: timestamp({ withTimezone: true }).notNull(),
    sourceKey: text(),
    currency: text().$type<Currency>(),
    launchedAt: timestamp({ withTimezone: true }),
    launchedBy: uuid().references(() => users.id),
    collectUntil: timestamp({ withTimezone: true }),
    endedAt: timestamp({ withTimezone: true }),
    endedBy: uuid().references(() => users.id),
    settledAt: timestamp({ withTimezone: true }),
    version: integer().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('campaigns_project_id_key').on(table.projectId),
    check(
      'campaigns_status_check',
      sql`${table.status} in ('draft', 'live', 'collecting', 'funded', 'failed', 'cancelled')`,
    ),
    check('campaigns_goal_check', sql`${table.goalCents} between 100 and 100000000`),
    check('campaigns_source_key_check', sql`char_length(${table.sourceKey}) between 1 and 64`),
    check(
      'campaigns_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    // A draft has launched nothing; a launched campaign keeps its currency and its source.
    check(
      'campaigns_launch_check',
      sql`(${table.status} = 'draft') = (${table.launchedAt} is null)
        and (${table.launchedAt} is null) = (${table.launchedBy} is null)
        and (${table.launchedAt} is null) = (${table.currency} is null)
        and (${table.launchedAt} is null or ${table.sourceKey} is not null)`,
    ),
    // Charging at the deadline starts a week to pay (#98); a campaign that never got there has none.
    check(
      'campaigns_collect_check',
      sql`(${table.status} in ('collecting', 'funded') and ${table.collectUntil} is not null)
        or (${table.status} in ('draft', 'live') and ${table.collectUntil} is null)
        or ${table.status} in ('failed', 'cancelled')`,
    ),
    // Someone cancels a campaign; Troupe alone (no one) when its project didn't ship in time (#99).
    check(
      'campaigns_ended_check',
      sql`(${table.status} in ('funded', 'failed', 'cancelled')) = (${table.endedAt} is not null)
        and (${table.endedBy} is null or ${table.status} = 'cancelled')
        and (${table.status} <> 'cancelled' or ${table.endedBy} is not null
          or ${table.collectUntil} is not null)`,
    ),
    // A campaign that collected settles: funded or failed, or cancelled with its project (#99).
    check(
      'campaigns_settled_check',
      sql`${table.settledAt} is null or (${table.collectUntil} is not null
        and ${table.status} in ('funded', 'failed', 'cancelled'))`,
    ),
    check('campaigns_version_check', sql`${table.version} >= 1`),
    check('campaigns_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);

/** A campaign's rewards, in their order. They change only while it is a draft. */
export const campaignRewards = pgTable(
  'campaign_rewards',
  {
    id: uuid().primaryKey(),
    campaignId: uuid()
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    title: text().notNull(),
    description: text(),
    minimumCents: bigint({ mode: 'number' }).notNull(),
    /** `limit` is a keyword in SQL. */
    backerLimit: integer(),
  },
  (table) => [
    uniqueIndex('campaign_rewards_campaign_id_position_key').on(table.campaignId, table.position),
    check('campaign_rewards_position_check', sql`${table.position} between 0 and 9`),
    check('campaign_rewards_title_check', sql`char_length(${table.title}) between 1 and 80`),
    check(
      'campaign_rewards_description_check',
      sql`char_length(${table.description}) between 1 and 1000`,
    ),
    check('campaign_rewards_minimum_check', sql`${table.minimumCents} between 100 and 1000000`),
    check('campaign_rewards_backer_limit_check', sql`${table.backerLimit} between 1 and 100000`),
  ],
);

/**
 * Backers' pledges. Troupe keeps Stripe's ids, never the card, and only the hash of the backer's
 * link (ADR 0011). A pledge is never deleted: a campaign with pledges is live, and stays.
 */
export const pledges = pgTable(
  'pledges',
  {
    id: uuid().primaryKey(),
    campaignId: uuid()
      .notNull()
      .references(() => campaigns.id),
    rewardId: uuid().references(() => campaignRewards.id),
    amountCents: bigint({ mode: 'number' }).notNull(),
    email: text(),
    refCode: text(),
    status: text().$type<PledgeStatus>().notNull(),
    stripeCustomerId: text().notNull(),
    checkoutSessionId: text().notNull(),
    checkoutExpiresAt: timestamp({ withTimezone: true }).notNull(),
    setupIntentId: text(),
    paymentMethodId: text(),
    linkTokenHash: text(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    activatedAt: timestamp({ withTimezone: true }),
    cancelledAt: timestamp({ withTimezone: true }),
    paymentIntentId: text(),
    paidAt: timestamp({ withTimezone: true }),
    chargeFailure: text(),
    payCheckoutSessionId: text(),
    payCheckoutExpiresAt: timestamp({ withTimezone: true }),
    payAttempts: integer().notNull().default(0),
    refundId: text(),
    refundedCents: bigint({ mode: 'number' }),
    endedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    uniqueIndex('pledges_checkout_session_id_key').on(table.checkoutSessionId),
    uniqueIndex('pledges_link_token_hash_key').on(table.linkTokenHash),
    uniqueIndex('pledges_payment_intent_id_key').on(table.paymentIntentId),
    uniqueIndex('pledges_pay_checkout_session_id_key').on(table.payCheckoutSessionId),
    index('pledges_campaign_id_status_idx').on(table.campaignId, table.status),
    index('pledges_reward_id_idx').on(table.rewardId),
    check('pledges_amount_check', sql`${table.amountCents} between 100 and 1000000`),
    check(
      'pledges_email_check',
      sql`${table.email} is null or char_length(${table.email}) between 3 and 254`,
    ),
    check('pledges_ref_code_check', sql`${table.refCode} ~ '^[2-9A-HJKMNP-TV-Z]{8}$'`),
    check(
      'pledges_status_check',
      sql`${table.status} in ('pending', 'active', 'expired', 'cancelled', 'released', 'charging',
        'paid', 'payment_failed', 'dropped', 'refunded')`,
    ),
    check('pledges_customer_check', sql`${table.stripeCustomerId} ~ '^cus_[A-Za-z0-9_]+$'`),
    check('pledges_checkout_check', sql`${table.checkoutSessionId} ~ '^cs_[A-Za-z0-9_]+$'`),
    check('pledges_setup_intent_check', sql`${table.setupIntentId} ~ '^seti_[A-Za-z0-9_]+$'`),
    check('pledges_payment_method_check', sql`${table.paymentMethodId} ~ '^pm_[A-Za-z0-9_]+$'`),
    check('pledges_link_token_hash_check', sql`${table.linkTokenHash} ~ '^[0-9a-f]{64}$'`),
    check('pledges_payment_intent_check', sql`${table.paymentIntentId} ~ '^pi_[A-Za-z0-9_]+$'`),
    check('pledges_charge_failure_check', sql`${table.chargeFailure} ~ '^[a-z_]{1,64}$'`),
    check(
      'pledges_pay_checkout_check',
      sql`${table.payCheckoutSessionId} ~ '^cs_[A-Za-z0-9_]+$'
        and (${table.payCheckoutSessionId} is null) = (${table.payCheckoutExpiresAt} is null)`,
    ),
    check('pledges_pay_attempts_check', sql`${table.payAttempts} >= 0`),
    check('pledges_refund_id_check', sql`${table.refundId} ~ '^re_[A-Za-z0-9_]+$'`),
    // A pledge that was active has its card and its link; one released before it became active
    // (its campaign was cancelled while its Checkout was open) has only the card.
    check(
      'pledges_saved_check',
      sql`${table.status} in ('pending', 'expired')
        or (${table.setupIntentId} is not null and ${table.paymentMethodId} is not null
          and (${table.status} = 'released' or (${table.linkTokenHash} is not null
            and ${table.activatedAt} is not null)))`,
    ),
    // Charged at the deadline (#98): with the payment, once paid, and with why a charge failed.
    // One released while charging (#99) keeps the payment Stripe cancelled.
    check(
      'pledges_charged_check',
      sql`(${table.status} not in ('charging', 'paid', 'payment_failed', 'dropped', 'refunded')
          or ${table.paymentIntentId} is not null)
        and (${table.paymentIntentId} is null or ${table.status} in ('charging', 'paid',
          'payment_failed', 'dropped', 'refunded', 'released'))
        and (${table.status} in ('paid', 'refunded')) = (${table.paidAt} is not null)
        and (${table.status} not in ('payment_failed', 'dropped') or ${table.chargeFailure} is not null)`,
    ),
    check(
      'pledges_refunded_check',
      sql`(${table.status} = 'refunded') = (${table.refundedCents} is not null)
        and (${table.refundedCents} is null or ${table.refundedCents} >= 0)
        and (${table.refundId} is null or ${table.status} = 'refunded')`,
    ),
    check(
      'pledges_ended_check',
      sql`(${table.status} in ('released', 'dropped', 'refunded')) = (${table.endedAt} is not null)`,
    ),
    check(
      'pledges_cancelled_check',
      sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`,
    ),
    check('pledges_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
