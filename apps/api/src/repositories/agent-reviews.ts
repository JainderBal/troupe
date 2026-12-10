import type { AgentReview, AgentReviewRequest } from '../domain/agent-reviews.js';
import type { Submission } from '../domain/submissions.js';

/** A review request whose submission is open for review, with that submission. */
export interface OpenReviewRequest {
  readonly request: AgentReviewRequest;
  readonly submission: Submission;
}

/**
 * Teammates' Claude Code reviews (#35): the requests for them, one per submission, and the reviews,
 * one per member and revision. Both go with their submission, the reviews with their revision.
 */
export interface AgentReviewRepository {
  /**
   * Saves a request for reviews of a submission.
   *
   * @throws Conflict `already_requested` when the submission has one
   */
  insertRequest(request: AgentReviewRequest): Promise<void>;
  /** The submission's request for reviews, or null. */
  request(submissionId: string): Promise<AgentReviewRequest | null>;
  /** The project's requests whose submission is open for review, the oldest request first. */
  openRequests(projectId: string): Promise<OpenReviewRequest[]>;
  /**
   * Saves a member's Claude Code review of a revision.
   *
   * @throws Conflict `already_reviewed` for the member's second review of a revision
   */
  insertReview(review: AgentReview): Promise<void>;
  /** A submission's Claude Code reviews, the latest first. */
  reviews(submissionId: string): Promise<AgentReview[]>;
}
