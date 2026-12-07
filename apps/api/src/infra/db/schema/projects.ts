import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { ProjectStatus, Role } from '../../../domain/projects.js';
import { versionColumn } from '../columns.js';
import { users } from './users.js';

/**
 * Projects (#13): where a collab lives. A project is deleted only while it is forming and its
 * creator is its only member; its memberships go with it.
 */
export const projects = pgTable(
  'projects',
  {
    id: uuid().primaryKey(),
    title: text().notNull(),
    story: text(),
    timezone: text().notNull(),
    status: text().$type<ProjectStatus>().notNull(),
    activatedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    check('projects_status_check', sql`${table.status} in ('forming', 'active', 'done')`),
    // The lifecycle (#17): each status has exactly the timestamps of the steps that led to it.
    check(
      'projects_lifecycle_check',
      sql`(${table.status} = 'forming' and ${table.activatedAt} is null and ${table.completedAt} is null)
        or (${table.status} = 'active' and ${table.activatedAt} is not null and ${table.completedAt} is null)
        or (${table.status} = 'done' and ${table.activatedAt} is not null and ${table.completedAt} is not null)`,
    ),
  ],
);

/**
 * Who is in each project, and as what (#13, #14). A user has one row per project: ending a
 * membership sets `left_at` and keeps the row, with its referral code.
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
    refCode: text().notNull().unique('project_members_ref_code_key'),
    joinedAt: timestamp({ withTimezone: true }).notNull(),
    leftAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique('project_members_project_user_key').on(table.projectId, table.userId),
    // A user's projects, newest first.
    index('project_members_user_project_idx').on(table.userId, table.projectId),
    check('project_members_role_check', sql`${table.role} in ('owner', 'member')`),
  ],
);
