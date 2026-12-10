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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Currency } from '../../../domain/money.js';
import type { LeaverRule, PayLineKind, ProposalStatus, SourceKind } from '../../../domain/terms.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Terms proposals (#16): numbered versions per project, at most one of them open. A proposal's
 * parts never change once stored; only its status and acceptances do.
 */
export const termsProposals = pgTable(
  'terms_proposals',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    parentVersion: integer(),
    proposedBy: uuid()
      .notNull()
      .references(() => users.id),
    status: text().$type<ProposalStatus>().notNull(),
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
    createdAt: timestamp({ withTimezone: true }).notNull(),
    closedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique('terms_proposals_project_version_key').on(table.projectId, table.version),
    uniqueIndex('terms_proposals_open_key')
      .on(table.projectId)
      .where(sql`${table.status} = 'open'`),
    check('terms_proposals_version_check', sql`${table.version} >= 1`),
    check(
      'terms_proposals_status_check',
      sql`${table.status} in ('open', 'superseded', 'accepted', 'declined', 'withdrawn', 'cancelled')`,
    ),
    check(
      'terms_proposals_currency_check',
      sql`${table.currency} in ('usd', 'cad', 'eur', 'gbp', 'aud')`,
    ),
    check(
      'terms_proposals_leaver_rule_check',
      sql`${table.leaverRule} in ('keep_approved', 'forfeit')`,
    ),
  ],
);

/** What each member delivers under a proposal, in the proposer's order. */
export const termsDeliverables = pgTable(
  'terms_deliverables',
  {
    proposalId: uuid()
      .notNull()
      .references(() => termsProposals.id, { onDelete: 'cascade' }),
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
    primaryKey({ name: 'terms_deliverables_pkey', columns: [table.proposalId, table.key] }),
    check('terms_deliverables_quantity_check', sql`${table.quantity} >= 1`),
  ],
);

/**
 * What each member is paid under a proposal (#95), in the columns of its kind: a share in basis
 * points, a fixed amount in cents of the proposal's currency, or a credit, which sets neither.
 */
export const termsSplitLines = pgTable(
  'terms_split_lines',
  {
    proposalId: uuid()
      .notNull()
      .references(() => termsProposals.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    position: integer().notNull(),
    kind: text().$type<PayLineKind>().notNull(),
    bps: integer(),
    cents: bigint({ mode: 'number' }),
  },
  (table) => [
    primaryKey({ name: 'terms_split_lines_pkey', columns: [table.proposalId, table.userId] }),
    // Each value is tested for null before its range: a check whose expression is null passes.
    check(
      'terms_split_lines_pay_check',
      sql`(${table.kind} = 'share'
          and ${table.bps} is not null and ${table.bps} between 0 and 10000
          and ${table.cents} is null)
        or (${table.kind} = 'fixed' and ${table.bps} is null
          and ${table.cents} is not null and ${table.cents} between 100 and 1000000000000)
        or (${table.kind} = 'credit' and ${table.bps} is null and ${table.cents} is null)`,
    ),
  ],
);

/** Where the money comes from under a proposal (#95), in the proposer's order. */
export const termsSources = pgTable(
  'terms_sources',
  {
    proposalId: uuid()
      .notNull()
      .references(() => termsProposals.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    position: integer().notNull(),
    label: text().notNull(),
    kind: text().$type<SourceKind>().notNull(),
    receiverId: uuid().references(() => users.id),
  },
  (table) => [
    primaryKey({ name: 'terms_sources_pkey', columns: [table.proposalId, table.key] }),
    check(
      'terms_sources_kind_check',
      sql`${table.kind} in ('through_troupe', 'kept', 'settled_up')`,
    ),
    // A settled-up source lands with one member, and no other kind does.
    check(
      'terms_sources_receiver_check',
      sql`(${table.kind} = 'settled_up') = (${table.receiverId} is not null)`,
    ),
    check('terms_sources_label_check', sql`${table.label} <> ''`),
  ],
);

/** Who accepted which version, and when. */
export const termsAcceptances = pgTable(
  'terms_acceptances',
  {
    proposalId: uuid()
      .notNull()
      .references(() => termsProposals.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    acceptedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'terms_acceptances_pkey', columns: [table.proposalId, table.userId] }),
  ],
);
