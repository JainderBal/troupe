import {
  type AgentReview,
  type AgentReviewRequest,
  alreadyRequested,
  alreadyReviewed,
} from '../../domain/agent-reviews.js';
import { type Submission, submissionNotFound } from '../../domain/submissions.js';
import type { AgentReviewRepository, OpenReviewRequest } from '../agent-reviews.js';
import { newestNotesFirst } from '../notes.js';
import type { MemoryStore } from './store.js';
import { SUBMISSIONS } from './submissions.js';
import { MemoryTable } from './table.js';

export const AGENT_REVIEW_REQUESTS = 'agent_review_requests';
export const AGENT_REVIEWS = 'agent_reviews';

/** A request, with its project for a project's deletion. */
type RequestRow = AgentReviewRequest & { readonly projectId: string };
/** A review, with its project for a project's deletion. */
type ReviewRow = AgentReview & { readonly projectId: string };

export class MemoryAgentReviewRepository implements AgentReviewRepository {
  readonly #submissions: MemoryTable<Submission>;
  readonly #requests: MemoryTable<RequestRow>;
  readonly #reviews: MemoryTable<ReviewRow>;

  constructor(store: MemoryStore) {
    this.#submissions = new MemoryTable(store, SUBMISSIONS);
    this.#requests = new MemoryTable(store, AGENT_REVIEW_REQUESTS);
    this.#reviews = new MemoryTable(store, AGENT_REVIEWS);
  }

  insertRequest(request: AgentReviewRequest): Promise<void> {
    // As Postgres's unique index on a submission's request would.
    if (this.#requests.all().some((other) => other.submissionId === request.submissionId)) {
      return Promise.reject(alreadyRequested());
    }
    const submission = this.#submissions.get(request.submissionId);
    if (submission === null) return Promise.reject(submissionNotFound());
    this.#requests.insert({ ...request, projectId: submission.projectId });
    return Promise.resolve();
  }

  request(submissionId: string): Promise<AgentReviewRequest | null> {
    const row = this.#requests.all().find((other) => other.submissionId === submissionId);
    if (row === undefined) return Promise.resolve(null);
    const { projectId: _projectId, ...request } = row;
    return Promise.resolve(request);
  }

  openRequests(projectId: string): Promise<OpenReviewRequest[]> {
    const open: OpenReviewRequest[] = [];
    for (const { projectId: inProject, ...request } of this.#requests.all()) {
      const submission = this.#submissions.get(request.submissionId);
      if (inProject === projectId && submission?.status === 'open') {
        open.push({ request, submission });
      }
    }
    return Promise.resolve(open.sort((a, b) => -newestNotesFirst(a.request, b.request)));
  }

  insertReview(review: AgentReview): Promise<void> {
    // As Postgres's unique index on each member's review of a revision would.
    const twice = this.#reviews
      .all()
      .some(
        (other) =>
          other.submissionId === review.submissionId &&
          other.revision === review.revision &&
          other.reviewerId === review.reviewerId,
      );
    if (twice) return Promise.reject(alreadyReviewed());
    const submission = this.#submissions.get(review.submissionId);
    if (submission === null) return Promise.reject(submissionNotFound());
    this.#reviews.insert({ ...review, projectId: submission.projectId });
    return Promise.resolve();
  }

  reviews(submissionId: string): Promise<AgentReview[]> {
    return Promise.resolve(
      this.#reviews
        .all()
        .filter((row) => row.submissionId === submissionId)
        .sort(newestNotesFirst)
        .map(({ projectId: _projectId, ...review }) => review),
    );
  }
}
