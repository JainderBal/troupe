import { and, asc, desc, eq, inArray, ne, type SQL, sql } from 'drizzle-orm';
import { alreadyEscalated, type Escalation } from '../../domain/checks.js';
import { alreadyApproved, type ApprovedDelivery, type Review } from '../../domain/reviews.js';
import {
  ACTIVE_SUBMISSION_STATUSES,
  type ReviewPolicy,
  type Revision,
  type Submission,
  submissionNotFound,
} from '../../domain/submissions.js';
import type { SubmissionQuery, SubmissionRepository } from '../../repositories/submissions.js';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';
import {
  reviewPolicies,
  submissionEscalations,
  submissionReviews,
  submissionRevisions,
  submissions,
} from './schema/submissions.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

const active = inArray(submissions.status, [...ACTIVE_SUBMISSION_STATUSES]);

export class PostgresSubmissionRepository implements SubmissionRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(submission: Submission, revision: Revision): Promise<void> {
    const db = this.#uow.executor();
    await db.insert(submissions).values(submission);
    await db.insert(submissionRevisions).values(toRow(revision));
  }

  async update(submission: Submission, revision?: Revision): Promise<void> {
    const db = this.#uow.executor();
    const {
      id,
      projectId: _projectId,
      taskId: _taskId,
      createdAt: _createdAt,
      ...rest
    } = submission;
    const updated = await db
      .update(submissions)
      .set(rest)
      .where(eq(submissions.id, id))
      .returning({ id: submissions.id });
    if (updated.length === 0) throw submissionNotFound();
    if (revision !== undefined) await db.insert(submissionRevisions).values(toRow(revision));
  }

  async get(projectId: string, id: string): Promise<Submission | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(submissions)
      .where(and(eq(submissions.projectId, projectId), eq(submissions.id, id)));
    return row ?? null;
  }

  async active(projectId: string, taskId: string): Promise<Submission | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(submissions)
      .where(and(eq(submissions.projectId, projectId), eq(submissions.taskId, taskId), active));
    return row ?? null;
  }

  activeBy(projectId: string, userId: string): Promise<Submission[]> {
    return this.#uow
      .executor()
      .select()
      .from(submissions)
      .where(and(eq(submissions.projectId, projectId), eq(submissions.submittedBy, userId), active))
      .orderBy(asc(submissions.createdAt), asc(submissions.id));
  }

  listBy(userId: string): Promise<Submission[]> {
    return this.#uow
      .executor()
      .select()
      .from(submissions)
      .where(eq(submissions.submittedBy, userId))
      .orderBy(asc(submissions.createdAt), asc(submissions.id));
  }

  async hasKept(projectId: string, taskId: string): Promise<boolean> {
    const [row] = await this.#uow
      .executor()
      .select({ id: submissions.id })
      .from(submissions)
      .where(
        and(
          eq(submissions.projectId, projectId),
          eq(submissions.taskId, taskId),
          ne(submissions.status, 'withdrawn'),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  revisions(submissionId: string): Promise<Revision[]> {
    return this.#uow
      .executor()
      .select()
      .from(submissionRevisions)
      .where(eq(submissionRevisions.submissionId, submissionId))
      .orderBy(desc(submissionRevisions.number));
  }

  open(projectId: string): Promise<Submission[]> {
    return this.#uow
      .executor()
      .select()
      .from(submissions)
      .where(and(eq(submissions.projectId, projectId), eq(submissions.status, 'open')))
      .orderBy(asc(submissions.createdAt), asc(submissions.id));
  }

  approved(projectId: string): Promise<ApprovedDelivery[]> {
    return this.#uow
      .executor()
      .select({ submission: submissions, revision: submissionRevisions })
      .from(submissions)
      .innerJoin(
        submissionRevisions,
        and(
          eq(submissionRevisions.submissionId, submissions.id),
          eq(submissionRevisions.number, submissions.currentRevision),
        ),
      )
      .where(and(eq(submissions.projectId, projectId), eq(submissions.status, 'approved')))
      .orderBy(asc(submissions.updatedAt), asc(submissions.id));
  }

  async insertReview(review: Review): Promise<void> {
    try {
      await this.#uow.executor().insert(submissionReviews).values(review);
    } catch (error) {
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'submission_reviews_approval_idx'
      ) {
        throw alreadyApproved();
      }
      throw error;
    }
  }

  reviews(submissionId: string): Promise<Review[]> {
    return this.#uow
      .executor()
      .select()
      .from(submissionReviews)
      .where(eq(submissionReviews.submissionId, submissionId))
      .orderBy(desc(submissionReviews.createdAt), desc(submissionReviews.id));
  }

  async insertEscalation(escalation: Escalation): Promise<void> {
    try {
      await this.#uow
        .executor()
        .insert(submissionEscalations)
        .values({ ...escalation, codes: [...escalation.codes] });
    } catch (error) {
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'submission_escalations_pkey'
      ) {
        throw alreadyEscalated();
      }
      throw error;
    }
  }

  async escalation(submissionId: string, revision: number): Promise<Escalation | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(submissionEscalations)
      .where(
        and(
          eq(submissionEscalations.submissionId, submissionId),
          eq(submissionEscalations.revision, revision),
        ),
      );
    return row ?? null;
  }

  list(projectId: string, query: SubmissionQuery): Promise<Submission[]> {
    const { status, taskId, submittedBy, before, limit } = query;
    const conditions: SQL[] = [eq(submissions.projectId, projectId)];
    if (status !== null) conditions.push(eq(submissions.status, status));
    if (taskId !== null) conditions.push(eq(submissions.taskId, taskId));
    if (submittedBy !== null) conditions.push(eq(submissions.submittedBy, submittedBy));
    if (before !== null) {
      conditions.push(
        sql`(${submissions.createdAt}, ${submissions.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(submissions)
      .where(and(...conditions))
      .orderBy(desc(submissions.createdAt), desc(submissions.id))
      .limit(limit + 1);
  }

  async reviewPolicy(projectId: string): Promise<ReviewPolicy | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(reviewPolicies)
      .where(eq(reviewPolicies.projectId, projectId));
    return row ?? null;
  }

  async saveReviewPolicy(policy: ReviewPolicy): Promise<void> {
    const { updatedBy, updatedAt } = policy;
    if (updatedBy === null || updatedAt === null) {
      throw new Error("Troupe's own review policy is never saved.");
    }
    const row = { ...policy, updatedBy, updatedAt };
    const { projectId: _projectId, ...change } = row;
    await this.#uow
      .executor()
      .insert(reviewPolicies)
      .values(row)
      .onConflictDoUpdate({ target: reviewPolicies.projectId, set: change });
  }
}

function toRow(revision: Revision) {
  return { ...revision, links: [...revision.links], assetIds: [...revision.assetIds] };
}
