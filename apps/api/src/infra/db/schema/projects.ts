import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { PageStatus, ProjectStatus, Role } from '../../../domain/projects.js';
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
    // The pitch (#90): the public description and video link, and the private plan.
    description: text(),
    pitchVideoUrl: text(),
    plan: text(),
    timezone: text().notNull(),
    status: text().$type<ProjectStatus>().notNull(),
    activatedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    // The unlisted page (#90). The token is shared in the open, so it is kept as it is, unique.
    pageStatus: text().$type<PageStatus>().notNull().default('draft'),
    pageToken: text().unique('projects_page_token_key'),
    pageOpenedAt: timestamp({ withTimezone: true }),
    pageClosedAt: timestamp({ withTimezone: true }),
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
    // The page (#90): a draft has no link yet; an open page has its token and when it was last
    // opened; a closed one also when it was closed.
    check(
      'projects_page_check',
      sql`(${table.pageStatus} = 'draft' and ${table.pageToken} is null and ${table.pageOpenedAt} is null and ${table.pageClosedAt} is null)
        or (${table.pageStatus} = 'open' and ${table.pageToken} is not null and ${table.pageOpenedAt} is not null and ${table.pageClosedAt} is null)
        or (${table.pageStatus} = 'closed' and ${table.pageToken} is not null and ${table.pageOpenedAt} is not null and ${table.pageClosedAt} is not null)`,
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
    // Whether the project page shows the member (#92); off until they turn it on.
    showOnPage: boolean().notNull().default(false),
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
