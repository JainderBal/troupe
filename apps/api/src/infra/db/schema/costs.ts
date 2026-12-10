import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ContributionStatus } from '../../../domain/contributions.js';
import type { CostLapseReason, CostStatus } from '../../../domain/costs.js';
import type { Currency } from '../../../domain/money.js';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Shared costs (#42), going with their project; each holds its version's terms. Every one is kept,
 * as the record of what was proposed, who answered and how it ended. A cost outlives the task it
 * pays for.
 */
export const costs = pgTable(
  'costs',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid().references(() => tasks.id, { onDelete: 'set null' }),
    proposedBy: uuid()
      .notNull()
      .references(() => users.id),
    purpose: text().notNull(),
    totalCents: integer().notNull(),
    currency: text().$type<Currency>().notNull(),
    deadline: timestamp({ withTimezone: true }).notNull(),
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    receiptRequired: boolean().notNull(),
    /** 1, then one more with each counter-offer. */
    version: integer().notNull(),
    versionBy: uuid()
      .notNull()
      .references(() => users.id),
    status: text().$type<CostStatus>().notNull(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: timestamp({ withTimezone: true }),
    reason: text(),
    lapseReason: text().$type<CostLapseReason>(),
    fundedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // A project's costs, newest first (read backwards), and the cascade from it.
    index('costs_project_idx').on(table.projectId, table.createdAt, table.id),
    // What deleting a task leaves without one.
    index('costs_task_idx').on(table.taskId),
    check(
      'costs_status_check',
      sql`${table.status} in ('open', 'approved', 'funding', 'funded', 'declined', 'cancelled')`,
    ),
    check('costs_purpose_check', sql`char_length(${table.purpose}) between 1 and 200`),
    // Whatever `COST_MAX_CENTS` allows, a cost is at least a unit of its currency.
    check('costs_total_check', sql`${table.totalCents} >= 100`),
    check('costs_currency_check', sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`),
    check('costs_version_check', sql`${table.version} >= 1`),
    // Open until everyone approves, someone declines or cancels it, or Troupe cancels it.
    check(
      'costs_decided_check',
      sql`(${table.status} = 'open') = (${table.decidedAt} is null)
        and (${table.status} = 'open' or ${table.lapseReason} is not null) = (${table.decidedBy} is null)`,
    ),
    // Whoever declines or cancels a cost says why; Troupe gives its reason instead.
    check(
      'costs_reason_check',
      sql`(${table.status} in ('declined', 'cancelled') and ${table.lapseReason} is null)
          = (${table.reason} is not null)
        and (${table.reason} is null or char_length(${table.reason}) between 1 and 1000)`,
    ),
    check(
      'costs_lapse_check',
      sql`${table.lapseReason} is null or (${table.status} = 'cancelled'
        and ${table.lapseReason} in ('member_joined', 'member_left', 'project_completed',
          'project_cancelled'))`,
    ),
    // Funded once every share is paid (#43); one cancelled after that keeps when.
    check(
      'costs_funded_check',
      sql`(${table.status} <> 'funded' or ${table.fundedAt} is not null)
        and (${table.status} not in ('open', 'approved', 'funding', 'declined')
          or ${table.fundedAt} is null)`,
    ),
    check('costs_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);

/** What each owner and member pays of a cost's version: zero for whoever pays none of it. */
export const costShares = pgTable(
  'cost_shares',
  {
    costId: uuid()
      .notNull()
      .references(() => costs.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    amountCents: integer().notNull(),
    /** Its place among the shares: the order members joined. */
    position: integer().notNull(),
  },
  (table) => [
    primaryKey({ name: 'cost_shares_pkey', columns: [table.costId, table.userId] }),
    check('cost_shares_amount_check', sql`${table.amountCents} >= 0`),
  ],
);

/** Who approved each version of a cost, and when: never taken back, one each per version. */
export const costApprovals = pgTable(
  'cost_approvals',
  {
    costId: uuid()
      .notNull()
      .references(() => costs.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    approvedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'cost_approvals_pkey',
      columns: [table.costId, table.version, table.userId],
    }),
  ],
);

/**
 * What Troupe asks each member for once a cost is approved (#43): their share, paid through
 * Checkout, one each per cost. A member's payment details stay with Stripe.
 */
export const costContributions = pgTable(
  'cost_contributions',
  {
    id: uuid().primaryKey(),
    costId: uuid()
      .notNull()
      .references(() => costs.id, { onDelete: 'cascade' }),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    amountCents: integer().notNull(),
    currency: text().$type<Currency>().notNull(),
    status: text().$type<ContributionStatus>().notNull(),
    checkoutSessionId: text(),
    checkoutExpiresAt: timestamp({ withTimezone: true }),
    payAttempts: integer().notNull(),
    paymentIntentId: text(),
    chargeId: text(),
    feeCents: integer(),
    paidAt: timestamp({ withTimezone: true }),
    remindedOn: date({ mode: 'string' }),
    cancelledAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // One per member and cost, and the cascade from the cost.
    uniqueIndex('cost_contributions_cost_user_key').on(table.costId, table.userId),
    // The cascade from the project.
    index('cost_contributions_project_idx').on(table.projectId),
    // A member's own, newest first (read backwards).
    index('cost_contributions_user_idx').on(table.userId, table.createdAt, table.id),
    // What the reminder sweep reads.
    index('cost_contributions_requested_idx')
      .on(table.createdAt)
      .where(sql`${table.status} = 'requested'`),
    uniqueIndex('cost_contributions_checkout_key').on(table.checkoutSessionId),
    uniqueIndex('cost_contributions_payment_key').on(table.paymentIntentId),
    check(
      'cost_contributions_status_check',
      sql`${table.status} in ('requested', 'paid', 'refunded', 'cancelled')`,
    ),
    check('cost_contributions_amount_check', sql`${table.amountCents} > 0`),
    check(
      'cost_contributions_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check('cost_contributions_attempts_check', sql`${table.payAttempts} >= 0`),
    // A Checkout has its expiry; a paid share, its payment; a cancelled one, when.
    check(
      'cost_contributions_checkout_check',
      sql`(${table.checkoutSessionId} is null) = (${table.checkoutExpiresAt} is null)`,
    ),
    check(
      'cost_contributions_paid_check',
      sql`(${table.status} in ('paid', 'refunded'))
          = (${table.paymentIntentId} is not null and ${table.paidAt} is not null)`,
    ),
    check(
      'cost_contributions_cancelled_check',
      sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`,
    ),
    // What Stripe kept is read from the payment's charge, once it settled.
    check(
      'cost_contributions_fee_check',
      sql`(${table.feeCents} is null) = (${table.chargeId} is null)
        and (${table.chargeId} is null or ${table.paymentIntentId} is not null)
        and (${table.feeCents} is null or ${table.feeCents} >= 0)`,
    ),
    check('cost_contributions_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
