import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { Role } from '../../../domain/projects.js';
import { projects } from './projects.js';
import { roles } from './roles.js';
import { users } from './users.js';

/**
 * Who is in each project, and as what (#13, #14): an owner, a member, or a joining member picked
 * for one of its open roles (#94). A user has one row per project: ending a membership sets
 * `left_at` and keeps the row, with its referral code.
 */
export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    role: text().$type<Role>().notNull(),
    // The open role they were picked for (#94). Roles are closed, never deleted: should one go,
    // its members stay.
    roleId: uuid().references(() => roles.id, { onDelete: 'set null' }),
    refCode: text().notNull().unique('project_members_ref_code_key'),
    // Whether the project page shows the member (#92); off until they turn it on.
    showOnPage: boolean().notNull().default(false),
    joinedAt: timestamp({ withTimezone: true }).notNull(),
    leftAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique('project_members_project_user_key').on(table.projectId, table.userId),
    // A user's projects, newest first.
    index('project_members_user_project_idx').on(table.userId, table.projectId),
    // Who fills each role's slots, and the cascade from it.
    index('project_members_role_idx').on(table.roleId),
    check('project_members_role_check', sql`${table.role} in ('owner', 'member', 'joining')`),
  ],
);
