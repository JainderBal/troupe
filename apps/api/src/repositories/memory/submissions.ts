import { alreadyEscalated, type Escalation } from '../../domain/checks.js';
import { alreadyApproved, type ApprovedDelivery, type Review } from '../../domain/reviews.js';
import type { ReviewPolicy, Revision, Submission } from '../../domain/submissions.js';
import { isActive, submissionNotFound } from '../../domain/submissions.js';
import { newestNotesFirst } from '../notes.js';
import type { SubmissionQuery, SubmissionRepository } from '../submissions.js';
import { olderThan } from './notes.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const SUBMISSIONS = 'submissions';
export const SUBMISSION_REVISIONS = 'submission_revisions';
export const REVIEW_POLICIES = 'review_policies';
export const SUBMISSION_REVIEWS = 'submission_reviews';
export const SUBMISSION_ESCALATIONS = 'submission_escalations';

/** A revision, keyed `<submissionId>:<number>`, with its project for a project's deletion. */
type RevisionRow = Revision & { readonly id: string; readonly projectId: string };
/** A policy, keyed by its project. */
type PolicyRow = ReviewPolicy & { readonly id: string };
/** A review, with its project for a project's deletion. */
type ReviewRow = Review & { readonly projectId: string };
/** An escalation, keyed `<submissionId>:<revision>`, with its project. */
type EscalationRow = Escalation & { readonly id: string; readonly projectId: string };

function revisionRow(revision: Revision, projectId: string): RevisionRow {
  return { ...revision, id: `${revision.submissionId}:${revision.number}`, projectId };
}

function toRevision({ id: _id, projectId: _projectId, ...revision }: RevisionRow): Revision {
  return revision;
}

export class MemorySubmissionRepository implements SubmissionRepository {
  readonly #submissions: MemoryTable<Submission>;
  readonly #revisions: MemoryTable<RevisionRow>;
  readonly #policies: MemoryTable<PolicyRow>;
  readonly #reviews: MemoryTable<ReviewRow>;
  readonly #escalations: MemoryTable<EscalationRow>;

  constructor(store: MemoryStore) {
    this.#submissions = new MemoryTable(store, SUBMISSIONS);
    this.#revisions = new MemoryTable(store, SUBMISSION_REVISIONS);
    this.#policies = new MemoryTable(store, REVIEW_POLICIES);
    this.#reviews = new MemoryTable(store, SUBMISSION_REVIEWS);
    this.#escalations = new MemoryTable(store, SUBMISSION_ESCALATIONS);
  }

  insert(submission: Submission, revision: Revision): Promise<void> {
    const taken = this.#submissions
      .all()
      .some((other) => other.taskId === submission.taskId && isActive(other));
    // As Postgres's unique index on a task's submission under way would.
    if (isActive(submission) && taken) {
      return Promise.reject(new Error(`Task ${submission.taskId} has a submission under way.`));
    }
    this.#submissions.insert(submission);
    this.#revisions.insert(revisionRow(revision, submission.projectId));
    return Promise.resolve();
  }

  update(submission: Submission, revision?: Revision): Promise<void> {
    if (!this.#submissions.update(submission)) return Promise.reject(submissionNotFound());
    if (revision !== undefined) {
      this.#revisions.insert(revisionRow(revision, submission.projectId));
    }
    return Promise.resolve();
  }

  get(projectId: string, id: string): Promise<Submission | null> {
    const submission = this.#submissions.get(id);
    return Promise.resolve(submission?.projectId === projectId ? submission : null);
  }

  active(projectId: string, taskId: string): Promise<Submission | null> {
    return Promise.resolve(
      this.#submissions
        .all()
        .find(
          (submission) =>
            submission.projectId === projectId &&
            submission.taskId === taskId &&
            isActive(submission),
        ) ?? null,
    );
  }

  activeBy(projectId: string, userId: string): Promise<Submission[]> {
    return Promise.resolve(
      this.#submissions
        .all()
        .filter(
          (submission) =>
            submission.projectId === projectId &&
            submission.submittedBy === userId &&
            isActive(submission),
        )
        .sort((a, b) => -newestNotesFirst(a, b)),
    );
  }

  listBy(userId: string): Promise<Submission[]> {
    return Promise.resolve(
      this.#submissions
        .all()
        .filter((submission) => submission.submittedBy === userId)
        .sort((a, b) => -newestNotesFirst(a, b)),
    );
  }

  hasKept(projectId: string, taskId: string): Promise<boolean> {
    return Promise.resolve(
      this.#submissions
        .all()
        .some(
          (submission) =>
            submission.projectId === projectId &&
            submission.taskId === taskId &&
            submission.status !== 'withdrawn',
        ),
    );
  }

  revisions(submissionId: string): Promise<Revision[]> {
    return Promise.resolve(
      this.#revisions
        .all()
        .filter((row) => row.submissionId === submissionId)
        .sort((a, b) => b.number - a.number)
        .map(toRevision),
    );
  }

  open(projectId: string): Promise<Submission[]> {
    return Promise.resolve(
      this.#submissions
        .all()
        .filter((submission) => submission.projectId === projectId && submission.status === 'open')
        .sort((a, b) => -newestNotesFirst(a, b)),
    );
  }

  approved(projectId: string): Promise<ApprovedDelivery[]> {
    return Promise.resolve(
      this.#submissions
        .all()
        .filter(
          (submission) => submission.projectId === projectId && submission.status === 'approved',
        )
        .sort(
          (a, b) =>
            a.updatedAt.getTime() - b.updatedAt.getTime() ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .map((submission) => {
          const row = this.#revisions.get(`${submission.id}:${submission.currentRevision}`);
          // A submission has each of its revisions.
          return { submission, revision: toRevision(row!) };
        }),
    );
  }

  insertReview(review: Review): Promise<void> {
    // As Postgres's unique index on each owner's approval of a revision would.
    const twice =
      review.decision === 'approve' &&
      this.#reviews
        .all()
        .some(
          (other) =>
            other.submissionId === review.submissionId &&
            other.revision === review.revision &&
            other.reviewerId === review.reviewerId &&
            other.decision === 'approve',
        );
    if (twice) return Promise.reject(alreadyApproved());
    const submission = this.#submissions.get(review.submissionId);
    if (submission === null) return Promise.reject(submissionNotFound());
    this.#reviews.insert({ ...review, projectId: submission.projectId });
    return Promise.resolve();
  }

  reviews(submissionId: string): Promise<Review[]> {
    return Promise.resolve(
      this.#reviews
        .all()
        .filter((row) => row.submissionId === submissionId)
        .sort(newestNotesFirst)
        .map(({ projectId: _projectId, ...review }) => review),
    );
  }

  insertEscalation(escalation: Escalation): Promise<void> {
    const id = `${escalation.submissionId}:${String(escalation.revision)}`;
    // As Postgres's key on a revision's escalation would.
    if (this.#escalations.get(id) !== null) return Promise.reject(alreadyEscalated());
    const submission = this.#submissions.get(escalation.submissionId);
    if (submission === null) return Promise.reject(submissionNotFound());
    this.#escalations.insert({ ...escalation, id, projectId: submission.projectId });
    return Promise.resolve();
  }

  escalation(submissionId: string, revision: number): Promise<Escalation | null> {
    const row = this.#escalations.get(`${submissionId}:${String(revision)}`);
    if (row === null) return Promise.resolve(null);
    const { id: _id, projectId: _projectId, ...escalation } = row;
    return Promise.resolve(escalation);
  }

  list(projectId: string, query: SubmissionQuery): Promise<Submission[]> {
    const { status, taskId, submittedBy, before, limit } = query;
    return Promise.resolve(
      this.#submissions
        .all()
        .filter(
          (submission) =>
            submission.projectId === projectId &&
            (status === null || submission.status === status) &&
            (taskId === null || submission.taskId === taskId) &&
            (submittedBy === null || submission.submittedBy === submittedBy) &&
            (before === null || olderThan(submission, before)),
        )
        .sort(newestNotesFirst)
        .slice(0, limit + 1),
    );
  }

  reviewPolicy(projectId: string): Promise<ReviewPolicy | null> {
    const row = this.#policies.get(projectId);
    if (row === null) return Promise.resolve(null);
    const { id: _id, ...policy } = row;
    return Promise.resolve(policy);
  }

  saveReviewPolicy(policy: ReviewPolicy): Promise<void> {
    const row = { ...policy, id: policy.projectId };
    if (!this.#policies.update(row)) this.#policies.insert(row);
    return Promise.resolve();
  }
}
