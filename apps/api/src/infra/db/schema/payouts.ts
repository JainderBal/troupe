import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Currency } from '../../../domain/money.js';
import type {
  LineBack,
  PayoutStatus,
  ReversalStatus,
  Statement,
  TransferStatus,
} from '../../../domain/payouts.js';
import { income } from './ledger.js';
import { projectMembers } from './members.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Payouts (#40): what a project holds in one currency, paid out by a statement every owner and
 * member approved by hand. Money records outlive nothing, so they don't go with their project,
 * which can't be deleted once it has income.
 */
export const payouts = pgTable(
  'payouts',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    number: integer().notNull(),
    currency: text().$type<Currency>().notNull(),
    status: text().$type<PayoutStatus>().notNull(),
    statementVersion: integer().notNull(),
    /** The current version's statement, line by line. */
    statement: jsonb().$type<Statement>().notNull(),
    proposedBy: uuid().references(() => users.id),
    declinedBy: uuid().references(() => users.id),
    comment: text(),
    approvedAt: timestamp({ withTimezone: true }),
    declinedAt: timestamp({ withTimezone: true }),
    paidAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('payouts_project_number_key').on(table.projectId, table.number),
    // One payout in each currency waits for approval at a time.
    uniqueIndex('payouts_open_key')
      .on(table.projectId, table.currency)
      .where(sql`${table.status} = 'proposed'`),
    // What the sweep sends again, across projects.
    index('payouts_status_idx').on(table.status, table.createdAt, table.id),
    check(
      'payouts_status_check',
      sql`${table.status} in ('proposed', 'approved', 'paying', 'paid', 'declined')`,
    ),
    check('payouts_currency_check', sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`),
    check('payouts_number_check', sql`${table.number} >= 1`),
    check('payouts_statement_version_check', sql`${table.statementVersion} >= 1`),
    check(
      'payouts_approved_check',
      sql`(${table.status} in ('approved', 'paying', 'paid')) = (${table.approvedAt} is not null)
        and (${table.status} = 'paid') = (${table.paidAt} is not null)`,
    ),
    // Declined by someone, who says why.
    check(
      'payouts_declined_check',
      sql`(${table.status} = 'declined') = (${table.declinedAt} is not null)
        and (${table.declinedAt} is null) = (${table.declinedBy} is null)
        and (${table.declinedAt} is null) = (${table.comment} is null)
        and (${table.comment} is null or char_length(${table.comment}) between 1 and 1000)`,
    ),
    check('payouts_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);

/** Who approved each version of a payout's statement, by hand, and when: one each per version. */
export const payoutApprovals = pgTable(
  'payout_approvals',
  {
    payoutId: uuid()
      .notNull()
      .references(() => payouts.id),
    statementVersion: integer().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    approvedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'payout_approvals_pkey',
      columns: [table.payoutId, table.statementVersion, table.userId],
    }),
  ],
);

/** One transfer per member and approved payout, to their payout account (#37, #40). */
export const transfers = pgTable(
  'transfers',
  {
    id: uuid().primaryKey(),
    payoutId: uuid()
      .notNull()
      .references(() => payouts.id),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    membershipId: uuid()
      .notNull()
      .references(() => projectMembers.id),
    amountCents: bigint({ mode: 'number' }).notNull(),
    costRepaidCents: bigint({ mode: 'number' }).notNull(),
    currency: text().$type<Currency>().notNull(),
    status: text().$type<TransferStatus>().notNull(),
    stripeTransferId: text(),
    reversedCents: bigint({ mode: 'number' }).notNull(),
    lastError: text(),
    sendingAt: timestamp({ withTimezone: true }),
    heldRemindedAt: timestamp({ withTimezone: true }),
    sentAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('transfers_payout_membership_key').on(table.payoutId, table.membershipId),
    uniqueIndex('transfers_stripe_transfer_id_key').on(table.stripeTransferId),
    // A member's transfers, newest first (read backwards), and what each held one waits for.
    index('transfers_user_idx').on(table.userId, table.createdAt, table.id),
    // What the sweep reminds of, across projects.
    index('transfers_status_idx').on(table.status, table.createdAt, table.id),
    index('transfers_project_idx').on(table.projectId),
    index('transfers_membership_idx').on(table.membershipId),
    check(
      'transfers_status_check',
      sql`${table.status} in ('held', 'pending', 'sent', 'failed', 'reversed', 'partially_reversed')`,
    ),
    check(
      'transfers_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check(
      'transfers_amount_check',
      sql`${table.amountCents} >= 0 and ${table.costRepaidCents} between 0 and ${table.amountCents}`,
    ),
    // Sent once, with Stripe's id; what came back of it never more than it sent.
    check(
      'transfers_sent_check',
      sql`(${table.status} in ('sent', 'reversed', 'partially_reversed'))
          = (${table.stripeTransferId} is not null)
        and (${table.stripeTransferId} is null) = (${table.sentAt} is null)
        and ${table.reversedCents} between 0 and ${table.amountCents}
        and (${table.stripeTransferId} is not null or ${table.reversedCents} = 0)`,
    ),
    check(
      'transfers_stripe_transfer_id_check',
      sql`${table.stripeTransferId} ~ '^tr_[A-Za-z0-9_]+$'`,
    ),
    check(
      'transfers_last_error_check',
      sql`${table.lastError} is null or char_length(${table.lastError}) between 1 and 1000`,
    ),
    check('transfers_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);

/** What a payout no longer covers of an income line, after a refund or a lost dispute (#40). */
export const payoutUnwinds = pgTable(
  'payout_unwinds',
  {
    id: uuid().primaryKey(),
    payoutId: uuid()
      .notNull()
      .references(() => payouts.id),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    incomeId: uuid()
      .notNull()
      .references(() => income.id),
    currency: text().$type<Currency>().notNull(),
    cents: bigint({ mode: 'number' }).notNull(),
    /** What each of the statement's lines gave back, by index. */
    lines: jsonb().$type<readonly LineBack[]>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    index('payout_unwinds_project_idx').on(table.projectId, table.createdAt, table.id),
    index('payout_unwinds_payout_idx').on(table.payoutId),
    index('payout_unwinds_income_idx').on(table.incomeId),
    check(
      'payout_unwinds_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check('payout_unwinds_cents_check', sql`${table.cents} > 0`),
  ],
);

/** What one member gives back of a payout after an unwind, and what they still owe (#40). */
export const transferReversals = pgTable(
  'transfer_reversals',
  {
    id: uuid().primaryKey(),
    unwindId: uuid()
      .notNull()
      .references(() => payoutUnwinds.id),
    payoutId: uuid()
      .notNull()
      .references(() => payouts.id),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    transferId: uuid().references(() => transfers.id),
    currency: text().$type<Currency>().notNull(),
    cents: bigint({ mode: 'number' }).notNull(),
    reversedCents: bigint({ mode: 'number' }).notNull(),
    carriedCents: bigint({ mode: 'number' }).notNull(),
    stripeReversalId: text(),
    status: text().$type<ReversalStatus>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('transfer_reversals_unwind_user_key').on(table.unwindId, table.userId),
    index('transfer_reversals_project_idx').on(table.projectId, table.createdAt, table.id),
    // What the sweep takes back again, across projects.
    index('transfer_reversals_status_idx').on(table.status, table.createdAt, table.id),
    index('transfer_reversals_payout_idx').on(table.payoutId),
    index('transfer_reversals_transfer_idx').on(table.transferId),
    check(
      'transfer_reversals_status_check',
      sql`${table.status} in ('pending', 'reversed', 'carried')`,
    ),
    check(
      'transfer_reversals_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    // Pending with nothing done yet; then what came back and what is carried make up all of it.
    check(
      'transfer_reversals_cents_check',
      sql`${table.cents} > 0
        and ${table.reversedCents} >= 0 and ${table.carriedCents} >= 0
        and ((${table.status} = 'pending' and ${table.reversedCents} = 0 and ${table.carriedCents} = 0)
          or (${table.status} <> 'pending'
            and ${table.reversedCents} + ${table.carriedCents} = ${table.cents}
            and (${table.status} = 'carried') = (${table.carriedCents} > 0)))`,
    ),
    check(
      'transfer_reversals_stripe_reversal_id_check',
      sql`${table.stripeReversalId} ~ '^trr_[A-Za-z0-9_]+$'`,
    ),
    check('transfer_reversals_updated_at_check', sql`${table.updatedAt} >= ${table.createdAt}`),
  ],
);
