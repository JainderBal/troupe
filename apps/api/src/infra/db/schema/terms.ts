import { sql } from 'drizzle-orm';
import {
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
import type { ProposalStatus } from '../../../domain/terms.js';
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

/** Each member's share under a proposal, in basis points. */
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
    bps: integer().notNull(),
  },
  (table) => [
    primaryKey({ name: 'terms_split_lines_pkey', columns: [table.proposalId, table.userId] }),
    check('terms_split_lines_bps_check', sql`${table.bps} between 0 and 10000`),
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
