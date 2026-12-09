import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Currency } from '../../../domain/money.js';
import type { PayKind, RoleStatus } from '../../../domain/roles.js';
import { byteOrderedText, versionColumn } from '../columns.js';
import { projects } from './projects.js';

/**
 * Open roles (#91): what a project's pitch asks for, going with their project. A role's pay is
 * kept in the columns of its kind: a share in basis points, or a fixed amount in cents with its
 * currency (ADR 0002); a credit sets none.
 */
export const roles = pgTable(
  'roles',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    description: text(),
    payKind: text().$type<PayKind>().notNull(),
    payBps: integer(),
    payCents: bigint({ mode: 'number' }),
    payCurrency: text().$type<Currency>(),
    slots: integer().notNull(),
    adultsOnly: boolean().notNull(),
    inPerson: boolean().notNull(),
    location: text(),
    questions: text().array().notNull(),
    videoRequired: boolean().notNull(),
    status: text().$type<RoleStatus>().notNull(),
    position: byteOrderedText().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    // A project's roles in order, which also serves the cascade from projects.
    index('roles_project_idx').on(table.projectId, table.position, table.id),
    // Each value is tested for null before its range: a check whose expression is null passes.
    check(
      'roles_pay_check',
      sql`(${table.payKind} = 'share'
          and ${table.payBps} is not null and ${table.payBps} between 1 and 10000
          and ${table.payCents} is null and ${table.payCurrency} is null)
        or (${table.payKind} = 'fixed' and ${table.payBps} is null
          and ${table.payCents} is not null and ${table.payCents} between 1 and 1000000000000
          and ${table.payCurrency} is not null
          and ${table.payCurrency} in ('usd', 'cad', 'eur', 'gbp', 'aud'))
        or (${table.payKind} = 'credit' and ${table.payBps} is null
          and ${table.payCents} is null and ${table.payCurrency} is null)`,
    ),
    // A paid or in-person role is for adults only.
    check(
      'roles_adults_check',
      sql`${table.adultsOnly} or (${table.payKind} = 'credit' and not ${table.inPerson})`,
    ),
    check('roles_location_check', sql`not ${table.inPerson} or ${table.location} is not null`),
    check('roles_slots_check', sql`${table.slots} between 1 and 20`),
    check('roles_questions_check', sql`cardinality(${table.questions}) <= 5`),
    check('roles_status_check', sql`${table.status} in ('open', 'closed')`),
    check('roles_title_check', sql`${table.title} <> ''`),
    check('roles_position_check', sql`${table.position} ~ '^[0-9a-z]*[1-9a-z]$'`),
  ],
);
