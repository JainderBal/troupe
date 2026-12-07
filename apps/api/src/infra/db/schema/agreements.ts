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
  uuid,
} from 'drizzle-orm/pg-core';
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
  },
  (table) => [
    unique('agreements_project_version_key').on(table.projectId, table.version),
    unique('agreements_proposal_key').on(table.proposalId),
    check('agreements_version_check', sql`${table.version} >= 1`),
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

/** Each member's share under an agreement, in basis points. */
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
    bps: integer().notNull(),
  },
  (table) => [
    primaryKey({ name: 'agreement_split_lines_pkey', columns: [table.agreementId, table.userId] }),
    check('agreement_split_lines_bps_check', sql`${table.bps} between 0 and 10000`),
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
