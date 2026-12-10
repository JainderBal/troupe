import type { Escalation } from '../domain/checks.js';
import type { TimePosition } from '../domain/pagination.js';
import type { ApprovedDelivery, Review } from '../domain/reviews.js';
import type {
  ReviewPolicy,
  Revision,
  Submission,
  SubmissionStatus,
} from '../domain/submissions.js';

export interface SubmissionQuery {
  readonly status: SubmissionStatus | null;
  readonly taskId: string | null;
  readonly submittedBy: string | null;
  readonly before: TimePosition | null;
  readonly limit: number;
}

/**
 * Deliveries (#33) and how they are approved (#34). A submission, its revisions and their reviews
 * go with their task and with their project; a revision is kept as it was handed in, its files by
 * id, and a review as it was given.
 */
export interface SubmissionRepository {
  /** Saves a new submission with its first revision. */
  insert(submission: Submission, revision: Revision): Promise<void>;
  /**
   * Saves a submission's new state, and its new revision when it has one.
   *
   * @throws NotFound `submission_not_found` when it is no longer there
   */
  update(submission: Submission, revision?: Revision): Promise<void>;
  get(projectId: string, id: string): Promise<Submission | null>;
  /** The task's submission under way (open, or with changes asked for), or null. */
  active(projectId: string, taskId: string): Promise<Submission | null>;
  /** The submissions `userId` has under way in the project, oldest first. */
  activeBy(projectId: string, userId: string): Promise<Submission[]>;
  /** Every submission `userId` handed in, in every project, oldest first (#58). */
  listBy(userId: string): Promise<Submission[]>;
  /** Whether the task has a submission that wasn't withdrawn: under way, or approved. */
  hasKept(projectId: string, taskId: string): Promise<boolean>;
  /** A submission's revisions, the latest first. */
  revisions(submissionId: string): Promise<Revision[]>;
  /** The project's submissions open for review, the oldest first. */
  open(projectId: string): Promise<Submission[]>;
  /**
   * The project's approved submissions, each with the revision approved, its last: the earliest
   * approved first. An approved submission never changes again, so it was approved when it last
   * changed.
   */
  approved(projectId: string): Promise<ApprovedDelivery[]>;
  /**
   * Saves an owner's review of one of the submission's revisions.
   *
   * @throws Conflict `already_approved` for a second approval of a revision by the same owner
   */
  insertReview(review: Review): Promise<void>;
  /** A submission's reviews, the latest first. */
  reviews(submissionId: string): Promise<Review[]>;
  /**
   * Saves a submitter's escalation of a revision (#35).
   *
   * @throws Conflict `already_escalated` for the same revision again
   */
  insertEscalation(escalation: Escalation): Promise<void>;
  /** The escalation of one of a submission's revisions, or null. */
  escalation(submissionId: string, revision: number): Promise<Escalation | null>;
  /**
   * A project's submissions, newest first (ties by id, highest first), from just before `before`,
   * up to `limit + 1`.
   */
  list(projectId: string, query: SubmissionQuery): Promise<Submission[]>;
  /** The project's review policy, once its owners changed it; null while it is Troupe's own. */
  reviewPolicy(projectId: string): Promise<ReviewPolicy | null>;
  /** Saves a policy its owners changed: never Troupe's own, so `updatedBy` and `updatedAt` hold. */
  saveReviewPolicy(policy: ReviewPolicy): Promise<void>;
}
