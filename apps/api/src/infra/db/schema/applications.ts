import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { ApplicationStatus } from '../../../domain/applications.js';
import type { ActorChannel } from '../../../domain/users.js';
import { versionColumn } from '../columns.js';
import { projectMembers } from './members.js';
import { projects } from './projects.js';
import { roles } from './roles.js';
import { users } from './users.js';

/**
 * Applications to a project's open roles (#93), going with their project. Their files are rows
 * of `assets` in the `application` scope, which go with the application too.
 */
export const applications = pgTable(
  'applications',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // Roles are closed, never deleted, so this cascades only as both go with their project.
    roleId: uuid()
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    applicantId: uuid()
      .notNull()
      .references(() => users.id),
    videoUrl: text(),
    answers: text().array().notNull(),
    sampleLinks: text().array().notNull(),
    adultConfirmedAt: timestamp({ withTimezone: true }),
    /** The membership of the member whose link brought the applicant: kept after they leave. */
    referredBy: uuid().references(() => projectMembers.id, { onDelete: 'set null' }),
    status: text().$type<ApplicationStatus>().notNull(),
    declineMessage: text(),
    decidedAt: timestamp({ withTimezone: true }),
    decidedBy: uuid().references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: versionColumn(),
  },
  (table) => [
    // One open application per person and project: applying again waits for a decision.
    uniqueIndex('applications_open_key')
      .on(table.projectId, table.applicantId)
      .where(sql`${table.status} = 'open'`),
    // A project's applications, newest first (read backwards), and the cascade from it.
    index('applications_project_idx').on(table.projectId, table.createdAt, table.id),
    // A person's own, newest first, and how many they made in the last day.
    index('applications_applicant_idx').on(table.applicantId, table.createdAt, table.id),
    // A role's, newest first.
    index('applications_role_idx').on(table.roleId, table.createdAt, table.id),
    // Those each member's link brought (#95).
    index('applications_referred_by_idx').on(table.referredBy),
    check(
      'applications_status_check',
      sql`${table.status} in ('open', 'accepted', 'declined', 'withdrawn')`,
    ),
    // Open, and decided by nobody yet; or closed, by someone, at some time.
    check(
      'applications_decided_check',
      sql`${table.status} = 'open' and ${table.decidedAt} is null and ${table.decidedBy} is null or ${table.status} <> 'open' and ${table.decidedAt} is not null and ${table.decidedBy} is not null`,
    ),
    check(
      'applications_decline_message_check',
      sql`${table.declineMessage} is null or ${table.status} = 'declined'`,
    ),
    check('applications_answers_check', sql`cardinality(${table.answers}) <= 5`),
    check('applications_sample_links_check', sql`cardinality(${table.sampleLinks}) <= 5`),
  ],
);

/**
 * Notes on applicants (#96), going with their application, and so with their project. Only the
 * project's owners read them; a note is never changed.
 */
export const applicantNotes = pgTable(
  'applicant_notes',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    applicationId: uuid()
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    authorId: uuid()
      .notNull()
      .references(() => users.id),
    body: text().notNull(),
    via: text().$type<ActorChannel>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // An application's notes, newest first (read backwards), and the cascade from it.
    index('applicant_notes_application_idx').on(table.applicationId, table.createdAt, table.id),
    // What a deleted project takes with it.
    index('applicant_notes_project_idx').on(table.projectId),
    check('applicant_notes_via_check', sql`${table.via} in ('web', 'claude_code')`),
    check('applicant_notes_body_check', sql`${table.body} <> ''`),
  ],
);
