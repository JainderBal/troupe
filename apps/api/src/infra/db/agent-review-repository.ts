import { and, asc, desc, eq } from 'drizzle-orm';
import {
  type AgentReview,
  type AgentReviewRequest,
  alreadyRequested,
  alreadyReviewed,
} from '../../domain/agent-reviews.js';
import type { AgentReviewRepository, OpenReviewRequest } from '../../repositories/agent-reviews.js';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';
import { agentReviewRequests, agentReviews, submissions } from './schema/submissions.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresAgentReviewRepository implements AgentReviewRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insertRequest(request: AgentReviewRequest): Promise<void> {
    try {
      await this.#uow.executor().insert(agentReviewRequests).values(request);
    } catch (error) {
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'agent_review_requests_submission_idx'
      ) {
        throw alreadyRequested();
      }
      throw error;
    }
  }

  async request(submissionId: string): Promise<AgentReviewRequest | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(agentReviewRequests)
      .where(eq(agentReviewRequests.submissionId, submissionId));
    return row ?? null;
  }

  openRequests(projectId: string): Promise<OpenReviewRequest[]> {
    return this.#uow
      .executor()
      .select({ request: agentReviewRequests, submission: submissions })
      .from(agentReviewRequests)
      .innerJoin(submissions, eq(submissions.id, agentReviewRequests.submissionId))
      .where(and(eq(submissions.projectId, projectId), eq(submissions.status, 'open')))
      .orderBy(asc(agentReviewRequests.createdAt), asc(agentReviewRequests.id));
  }

  async insertReview(review: AgentReview): Promise<void> {
    try {
      await this.#uow
        .executor()
        .insert(agentReviews)
        .values({ ...review, findings: [...review.findings] });
    } catch (error) {
      if (
        sqlStateOf(error) === SQLSTATE.uniqueViolation &&
        constraintOf(error) === 'agent_reviews_reviewer_idx'
      ) {
        throw alreadyReviewed();
      }
      throw error;
    }
  }

  reviews(submissionId: string): Promise<AgentReview[]> {
    return this.#uow
      .executor()
      .select()
      .from(agentReviews)
      .where(eq(agentReviews.submissionId, submissionId))
      .orderBy(desc(agentReviews.createdAt), desc(agentReviews.id));
  }
}
