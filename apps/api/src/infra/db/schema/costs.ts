import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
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
      sql`${table.status} in ('open', 'approved', 'declined', 'cancelled')`,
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
