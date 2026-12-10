import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  IncomeKind,
  IncomeStatus,
  LedgerEntryKind,
  Mismatch,
} from '../../../domain/ledger.js';
import type { Currency } from '../../../domain/money.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Income (#39): one row per payment into a project, by its PaymentIntent and its charge. Money
 * records outlive nothing: a project with income can't be deleted.
 */
export const income = pgTable(
  'income',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    kind: text().$type<IncomeKind>().notNull(),
    sourceKey: text().notNull(),
    originId: uuid(),
    refCode: text(),
    paymentIntentId: text().notNull(),
    chargeId: text().notNull(),
    amountCents: bigint({ mode: 'number' }).notNull(),
    currency: text().$type<Currency>().notNull(),
    // What Stripe kept and what Troupe holds, from the charge's balance transaction.
    balanceTransactionId: text(),
    grossCents: bigint({ mode: 'number' }),
    feeCents: bigint({ mode: 'number' }),
    netCents: bigint({ mode: 'number' }),
    settledCurrency: text().$type<Currency>(),
    refundedCents: bigint({ mode: 'number' }).notNull(),
    disputeStatus: text(),
    status: text().$type<IncomeStatus>().notNull(),
    agreementVersion: integer(),
    payerEmail: text(),
    payerCountry: text(),
    paidAt: timestamp({ withTimezone: true }).notNull(),
    recordedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('income_payment_intent_id_key').on(table.paymentIntentId),
    uniqueIndex('income_charge_id_key').on(table.chargeId),
    index('income_project_paid_at_idx').on(table.projectId, table.paidAt, table.id),
    // What each member's link brought (#101), and the income list's filter by ref code.
    index('income_project_ref_code_idx').on(table.projectId, table.refCode),
    check('income_kind_check', sql`${table.kind} in ('pledge', 'sale', 'settle_up')`),
    check(
      'income_status_check',
      sql`${table.status} in ('pending_fee', 'recorded', 'partially_refunded', 'refunded', 'disputed')`,
    ),
    check('income_source_key_check', sql`char_length(${table.sourceKey}) between 1 and 64`),
    check('income_ref_code_check', sql`${table.refCode} ~ '^[2-9A-HJKMNP-TV-Z]{8}$'`),
    check('income_payment_intent_id_check', sql`${table.paymentIntentId} ~ '^pi_[A-Za-z0-9_]+$'`),
    check('income_charge_id_check', sql`${table.chargeId} ~ '^(ch|py)_[A-Za-z0-9_]+$'`),
    check('income_currency_check', sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`),
    check('income_amount_check', sql`${table.amountCents} > 0`),
    check('income_refunded_check', sql`${table.refundedCents} between 0 and ${table.amountCents}`),
    // A settlement is all there or not at all, and only a pending fee has none.
    check(
      'income_settlement_check',
      sql`(${table.balanceTransactionId} is null) = (${table.status} = 'pending_fee')
        and (${table.grossCents} is null) = (${table.balanceTransactionId} is null)
        and (${table.feeCents} is null) = (${table.balanceTransactionId} is null)
        and (${table.netCents} is null) = (${table.balanceTransactionId} is null)
        and (${table.settledCurrency} is null) = (${table.balanceTransactionId} is null)`,
    ),
    check(
      'income_balance_transaction_id_check',
      sql`${table.balanceTransactionId} ~ '^txn_[A-Za-z0-9_]+$'`,
    ),
    check('income_net_check', sql`${table.netCents} = ${table.grossCents} - ${table.feeCents}`),
    check(
      'income_settled_currency_check',
      sql`${table.settledCurrency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check('income_dispute_status_check', sql`char_length(${table.disputeStatus}) between 1 and 64`),
    check('income_agreement_version_check', sql`${table.agreementVersion} >= 1`),
    check('income_payer_email_check', sql`char_length(${table.payerEmail}) between 3 and 512`),
    check('income_payer_country_check', sql`${table.payerCountry} ~ '^[A-Z]{2}$'`),
  ],
);

/**
 * The ledger (#39): append-only, so a trigger refuses updates and deletes, and a correction is a
 * new entry. An entry that mirrors a balance transaction is there once per kind.
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    kind: text().$type<LedgerEntryKind>().notNull(),
    cents: bigint({ mode: 'number' }).notNull(),
    currency: text().$type<Currency>().notNull(),
    incomeId: uuid().references(() => income.id),
    memberId: uuid().references(() => users.id),
    balanceTransactionId: text(),
    occurredAt: timestamp({ withTimezone: true }).notNull(),
    recordedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    index('ledger_entries_project_occurred_at_idx').on(table.projectId, table.occurredAt, table.id),
    index('ledger_entries_income_id_idx').on(table.incomeId),
    uniqueIndex('ledger_entries_balance_transaction_kind_key').on(
      table.balanceTransactionId,
      table.kind,
    ),
    check(
      'ledger_entries_kind_check',
      sql`${table.kind} in ('income', 'fee', 'refund', 'refund_fee', 'refund_reversal', 'dispute', 'dispute_reversal', 'dispute_fee', 'cost_contribution', 'cost_release', 'cost_repaid', 'transfer', 'transfer_reversal')`,
    ),
    check('ledger_entries_cents_check', sql`${table.cents} <> 0`),
    check(
      'ledger_entries_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check(
      'ledger_entries_balance_transaction_id_check',
      sql`${table.balanceTransactionId} ~ '^txn_[A-Za-z0-9_]+$'`,
    ),
  ],
);

/** Reconciliations (#39): each comparison of a project's ledger with Stripe, as it found it. */
export const reconciliations = pgTable(
  'reconciliations',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    requestedBy: uuid().references(() => users.id),
    windowStart: timestamp({ withTimezone: true }).notNull(),
    windowEnd: timestamp({ withTimezone: true }).notNull(),
    checked: integer().notNull(),
    recorded: integer().notNull(),
    mismatches: jsonb().$type<readonly Mismatch[]>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    index('reconciliations_project_created_at_idx').on(table.projectId, table.createdAt, table.id),
    check('reconciliations_window_check', sql`${table.windowStart} < ${table.windowEnd}`),
    check(
      'reconciliations_counts_check',
      sql`${table.recorded} >= 0 and ${table.recorded} <= ${table.checked}`,
    ),
    check(
      'reconciliations_mismatches_check',
      sql`jsonb_typeof(${table.mismatches}) = 'array' and jsonb_array_length(${table.mismatches}) <= 100`,
    ),
  ],
);
