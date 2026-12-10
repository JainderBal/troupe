import type { TimePosition } from '../domain/pagination.js';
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
 * Deliveries (#33) and how they are approved. A submission and its revisions go with their task
 * and with their project; a revision is kept as it was handed in, its files by id.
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
  /** Whether the task has a submission that wasn't withdrawn: under way, or approved. */
  hasKept(projectId: string, taskId: string): Promise<boolean>;
  /** A submission's revisions, the latest first. */
  revisions(submissionId: string): Promise<Revision[]>;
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
