import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AgentVerdict } from '../../../domain/agent-reviews.js';
import type { Finding } from '../../../domain/checks.js';
import type { ReviewDecision } from '../../../domain/reviews.js';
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

/**
 * Owners' reviews of deliveries (#34): an approval of one revision, or a request for changes to
 * it, kept as it was given. A review goes with the revision it is about.
 */
export const submissionReviews = pgTable(
  'submission_reviews',
  {
    id: uuid().primaryKey(),
    submissionId: uuid().notNull(),
    revision: integer().notNull(),
    reviewerId: uuid()
      .notNull()
      .references(() => users.id),
    decision: text().$type<ReviewDecision>().notNull(),
    comment: text(),
    selfApproval: boolean().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'submission_reviews_revision_fk',
      columns: [table.submissionId, table.revision],
      foreignColumns: [submissionRevisions.submissionId, submissionRevisions.number],
    }).onDelete('cascade'),
    // A submission's reviews, a revision's together, and what a deleted revision takes.
    index('submission_reviews_revision_idx').on(
      table.submissionId,
      table.revision,
      table.createdAt,
    ),
    // Each owner approves a revision once, even twice at the same moment.
    uniqueIndex('submission_reviews_approval_idx')
      .on(table.submissionId, table.revision, table.reviewerId)
      .where(sql`${table.decision} = 'approve'`),
    check(
      'submission_reviews_decision_check',
      sql`${table.decision} in ('approve', 'request_changes')`,
    ),
    check('submission_reviews_revision_check', sql`${table.revision} >= 1`),
    // Asking for changes says which; an approval may say nothing.
    check(
      'submission_reviews_comment_check',
      sql`(${table.comment} is null or ${table.comment} <> '') and (${table.decision} = 'approve' or ${table.comment} is not null)`,
    ),
    // Only an approval is someone's own.
    check(
      'submission_reviews_self_approval_check',
      sql`not ${table.selfApproval} or ${table.decision} = 'approve'`,
    ),
  ],
);

/**
 * A submitter's escalation of one revision (#35): the owners decide on it despite what the rules
 * found, once per revision. It goes with its revision.
 */
export const submissionEscalations = pgTable(
  'submission_escalations',
  {
    submissionId: uuid().notNull(),
    revision: integer().notNull(),
    escalatedBy: uuid()
      .notNull()
      .references(() => users.id),
    /** The blocking findings it overrides, by code. */
    codes: text().array().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'submission_escalations_pkey',
      columns: [table.submissionId, table.revision],
    }),
    foreignKey({
      name: 'submission_escalations_revision_fk',
      columns: [table.submissionId, table.revision],
      foreignColumns: [submissionRevisions.submissionId, submissionRevisions.number],
    }).onDelete('cascade'),
    check('submission_escalations_codes_check', sql`cardinality(${table.codes}) between 1 and 20`),
  ],
);

/** A request that teammates' Claude Code review a submission (#35): one per submission. */
export const agentReviewRequests = pgTable(
  'agent_review_requests',
  {
    id: uuid().primaryKey(),
    submissionId: uuid()
      .notNull()
      .references(() => submissions.id, { onDelete: 'cascade' }),
    requestedBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('agent_review_requests_submission_idx').on(table.submissionId)],
);

/**
 * A teammate's Claude Code review of one revision (#35), kept as it was posted: advice, once per
 * member and revision. It goes with its revision.
 */
export const agentReviews = pgTable(
  'agent_reviews',
  {
    id: uuid().primaryKey(),
    submissionId: uuid().notNull(),
    revision: integer().notNull(),
    reviewerId: uuid()
      .notNull()
      .references(() => users.id),
    verdict: text().$type<AgentVerdict>().notNull(),
    findings: jsonb().$type<Finding[]>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'agent_reviews_revision_fk',
      columns: [table.submissionId, table.revision],
      foreignColumns: [submissionRevisions.submissionId, submissionRevisions.number],
    }).onDelete('cascade'),
    // Each member's Claude Code reviews a revision once, even twice at the same moment; this
    // also serves a submission's reviews, and what a deleted revision takes.
    uniqueIndex('agent_reviews_reviewer_idx').on(
      table.submissionId,
      table.revision,
      table.reviewerId,
    ),
    check('agent_reviews_verdict_check', sql`${table.verdict} in ('pass', 'fail')`),
    check('agent_reviews_revision_check', sql`${table.revision} >= 1`),
    // Up to 20 findings, and a failing review says why. A case, so a findings value that is not
    // an array fails the check rather than the length function.
    check(
      'agent_reviews_findings_check',
      sql`case when jsonb_typeof(${table.findings}) = 'array' then jsonb_array_length(${table.findings}) <= 20 and (${table.verdict} = 'pass' or jsonb_array_length(${table.findings}) >= 1) else false end`,
    ),
  ],
);
