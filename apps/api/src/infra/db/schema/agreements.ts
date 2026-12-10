import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Currency } from '../../../domain/money.js';
import type { LeaverRule, PayLineKind, SourceKind } from '../../../domain/terms.js';
import { projects } from './projects.js';
import { termsProposals } from './terms.js';
import { users } from './users.js';

/**
 * Agreements (#17): terms every member accepted, a row per version. Their parts are copies of the
 * accepted proposal's. Nothing changes them: a trigger refuses every update, here and in the
 * part tables, and they go only with their project.
 */
export const agreements = pgTable(
  'agreements',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    proposalId: uuid()
      .notNull()
      .references(() => termsProposals.id, { onDelete: 'cascade' }),
    proposalVersion: integer().notNull(),
    effectiveFrom: timestamp({ withTimezone: true }).notNull(),
    startDate: date({ mode: 'string' }),
    endDate: date({ mode: 'string' }),
    notes: text(),
    releaseDate: date({ mode: 'string' }),
    currency: text().$type<Currency>().notNull(),
    costsRepaidFirst: boolean().notNull(),
    conceptOwnerId: uuid()
      .notNull()
      .references(() => users.id),
    leaverRule: text().$type<LeaverRule>().notNull(),
  },
  (table) => [
    unique('agreements_project_version_key').on(table.projectId, table.version),
    unique('agreements_proposal_key').on(table.proposalId),
    check('agreements_version_check', sql`${table.version} >= 1`),
    check(
      'agreements_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check('agreements_leaver_rule_check', sql`${table.leaverRule} in ('keep_approved', 'forfeit')`),
  ],
);

/** What each member delivers under an agreement, in the agreed order. */
export const agreementDeliverables = pgTable(
  'agreement_deliverables',
  {
    agreementId: uuid()
      .notNull()
      .references(() => agreements.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    position: integer().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    description: text().notNull(),
    quantity: integer().notNull(),
    dueDate: date({ mode: 'string' }),
  },
  (table) => [
    primaryKey({ name: 'agreement_deliverables_pkey', columns: [table.agreementId, table.key] }),
    check('agreement_deliverables_quantity_check', sql`${table.quantity} >= 1`),
  ],
);

/** What each member is paid under an agreement, kept as a proposal's lines are (#95). */
export const agreementSplitLines = pgTable(
  'agreement_split_lines',
  {
    agreementId: uuid()
      .notNull()
      .references(() => agreements.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    position: integer().notNull(),
    kind: text().$type<PayLineKind>().notNull(),
    bps: integer(),
    cents: bigint({ mode: 'number' }),
  },
  (table) => [
    primaryKey({ name: 'agreement_split_lines_pkey', columns: [table.agreementId, table.userId] }),
    // Each value is tested for null before its range: a check whose expression is null passes.
    check(
      'agreement_split_lines_pay_check',
      sql`(${table.kind} = 'share'
          and ${table.bps} is not null and ${table.bps} between 0 and 10000
          and ${table.cents} is null)
        or (${table.kind} = 'fixed' and ${table.bps} is null
          and ${table.cents} is not null and ${table.cents} between 100 and 1000000000000)
        or (${table.kind} = 'credit' and ${table.bps} is null and ${table.cents} is null)`,
    ),
  ],
);

/** Where the money comes from under an agreement (#95), in the agreed order. */
export const agreementSources = pgTable(
  'agreement_sources',
  {
    agreementId: uuid()
      .notNull()
      .references(() => agreements.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    position: integer().notNull(),
    label: text().notNull(),
    kind: text().$type<SourceKind>().notNull(),
    receiverId: uuid().references(() => users.id),
  },
  (table) => [
    primaryKey({ name: 'agreement_sources_pkey', columns: [table.agreementId, table.key] }),
    check(
      'agreement_sources_kind_check',
      sql`${table.kind} in ('through_troupe', 'kept', 'settled_up')`,
    ),
    // A settled-up source lands with one member, and no other kind does.
    check(
      'agreement_sources_receiver_check',
      sql`(${table.kind} = 'settled_up') = (${table.receiverId} is not null)`,
    ),
    check('agreement_sources_label_check', sql`${table.label} <> ''`),
  ],
);

/** Who accepted the terms an agreement froze, and when. */
export const agreementAcceptances = pgTable(
  'agreement_acceptances',
  {
    agreementId: uuid()
      .notNull()
      .references(() => agreements.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    acceptedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'agreement_acceptances_pkey', columns: [table.agreementId, table.userId] }),
  ],
);
