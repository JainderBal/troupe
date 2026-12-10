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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { SubmissionStatus, WithdrawReason } from '../../../domain/submissions.js';
import type { ActorChannel } from '../../../domain/users.js';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Each project's review policy (#33), once its owners change it: until then it is Troupe's own, at
 * version 1, so a row starts at version 2.
 */
export const reviewPolicies = pgTable(
  'review_policies',
  {
    projectId: uuid()
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    requiredOwnerApprovals: integer().notNull(),
    allowSoleOwnerSelfApproval: boolean().notNull(),
    updatedBy: uuid()
      .notNull()
      .references(() => users.id),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: integer().notNull(),
  },
  (table) => [
    check('review_policies_version_check', sql`${table.version} >= 2`),
    check('review_policies_approvals_check', sql`${table.requiredOwnerApprovals} between 1 and 10`),
  ],
);

/** Members' deliveries (#33): a task's work, handed in for review. */
export const submissions = pgTable(
  'submissions',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    deliverableKey: text(),
    submittedBy: uuid()
      .notNull()
      .references(() => users.id),
    status: text().$type<SubmissionStatus>().notNull(),
    currentRevision: integer().notNull(),
    withdrawnReason: text().$type<WithdrawReason>(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: integer().notNull(),
  },
  (table) => [
    // A project's submissions, newest first read backwards, and what a deleted project takes.
    index('submissions_project_idx').on(table.projectId, table.createdAt, table.id),
    // A task's submissions, and what a deleted task takes with it.
    index('submissions_task_idx').on(table.taskId),
    // One under way per task, even for two people handing in at once.
    uniqueIndex('submissions_task_active_idx')
      .on(table.taskId)
      .where(sql`${table.status} in ('open', 'changes_requested')`),
    check(
      'submissions_status_check',
      sql`${table.status} in ('open', 'changes_requested', 'approved', 'withdrawn')`,
    ),
    check(
      'submissions_withdrawn_check',
      sql`(${table.status} = 'withdrawn') = (${table.withdrawnReason} is not null)`,
    ),
    check(
      'submissions_withdrawn_reason_check',
      sql`${table.withdrawnReason} in ('withdrawn', 'reassigned', 'review_waived', 'submitter_left')`,
    ),
    check('submissions_revision_check', sql`${table.currentRevision} >= 1`),
    check('submissions_version_check', sql`${table.version} >= 1`),
    check(
      'submissions_deliverable_key_check',
      sql`${table.deliverableKey} is null or ${table.deliverableKey} <> ''`,
    ),
  ],
);

/**
 * Each handing-in of a submission (#33), kept as it was. Its files are the project's, by id: one
 * deleted since is left out when read, so a revision keeps no file from going.
 */
export const submissionRevisions = pgTable(
  'submission_revisions',
  {
    submissionId: uuid()
      .notNull()
      .references(() => submissions.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    note: text(),
    links: text().array().notNull(),
    assetIds: uuid().array().notNull(),
    via: text().$type<ActorChannel>().notNull(),
    submittedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.submissionId, table.number] }),
    check('submission_revisions_number_check', sql`${table.number} >= 1`),
    check('submission_revisions_note_check', sql`${table.note} is null or ${table.note} <> ''`),
    // Proof: up to 20 links and 20 files, and at least one of either.
    check(
      'submission_revisions_proof_check',
      sql`cardinality(${table.links}) <= 20 and cardinality(${table.assetIds}) <= 20 and cardinality(${table.links}) + cardinality(${table.assetIds}) >= 1`,
    ),
    check('submission_revisions_via_check', sql`${table.via} in ('web', 'claude_code')`),
  ],
);
