import {
  type AgentReview,
  type AgentReviewInput,
  type AgentReviewRequest,
  assertAgentReviewable,
  assertRequestable,
  newAgentReview,
  parseAgentReview,
} from '../domain/agent-reviews.js';
import { FINDING_SEVERITIES, type FindingSeverity } from '../domain/checks.js';
import { isUuid } from '../domain/ids.js';
import { type Submission, submissionNotFound } from '../domain/submissions.js';
import type { Task } from '../domain/tasks.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AgentReviewRepository } from '../repositories/agent-reviews.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import { taskNotFound, type TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertAllowed, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface AgentReviewServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly submissions: SubmissionRepository;
  readonly agentReviews: AgentReviewRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A request for reviews, with who made it. */
export interface ReviewRequestView {
  readonly request: AgentReviewRequest;
  readonly requestedBy: User | null;
}

/** What asking for reviews did: the request, and whether it is new or was made already. */
export interface ReviewRequestOutcome extends ReviewRequestView {
  readonly created: boolean;
}

/** An open request for reviews, with the work to review. */
export interface OpenReviewRequestView extends ReviewRequestView {
  readonly submission: Submission;
  readonly task: Task;
  readonly submitter: User | null;
}

/** A Claude Code review, with the member whose Claude Code posted it. */
export interface AgentReviewView {
  readonly review: AgentReview;
  readonly reviewer: User | null;
}

/** A submission's request for reviews, if one was made, and its reviews, the latest first. */
export interface AgentReviewsView {
  readonly request: ReviewRequestView | null;
  readonly reviews: readonly AgentReviewView[];
}

/**
 * Teammates' Claude Code reviews of deliveries (#35). The submitter or an owner asks for them in
 * the web app; then every other member's own Claude Code sees the request, looks at the work on
 * its own computer, and posts its verdict and findings once per revision. A review is advice:
 * only people approve, and no review holds an approval.
 */
export class AgentReviewService {
  readonly #deps: AgentReviewServiceDeps;

  constructor(deps: AgentReviewServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Asks teammates' Claude Code to review a submission, by hand: its submitter, or an owner. Asking
   * again gives the request already made.
   *
   * @throws NotFound `submission_not_found`
   * @throws Forbidden `not_allowed`, or `agent_not_allowed` for an agent
   * @throws InvalidState `submission_closed` or `project_done`
   */
  async request(
    actor: Actor,
    projectId: string,
    submissionId: string,
  ): Promise<ReviewRequestOutcome> {
    const { unitOfWork, authz, agentReviews, events, ids, clock, logger, users } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const submission = await this.#submission(projectId, submissionId);
      assertAllowed(actor, access, 'submission.request_agent_review', {
        createdBy: submission.submittedBy,
      });
      assertRequestable(submission);
      const made = await agentReviews.request(submission.id);
      if (made !== null) return { request: made, created: false };
      const task = await this.#task(projectId, submission.taskId);
      const request: AgentReviewRequest = {
        id: ids.next(),
        submissionId: submission.id,
        requestedBy: actor.userId,
        createdAt: clock.now(),
      };
      await agentReviews.insertRequest(request);
      await events.record({
        type: 'submission.review_requested',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          submissionId: submission.id,
          taskId: task.id,
          title: task.title,
          revision: submission.currentRevision,
          submittedBy: submission.submittedBy,
          requestId: request.id,
        },
      });
      return { request, created: true };
    });
    if (result.created) logger.info({ projectId, submissionId }, 'agent reviews requested');
    return { ...result, requestedBy: await users.get(result.request.requestedBy) };
  }

  /**
   * The project's open requests that are the actor's to answer, the oldest first: work open for
   * review that someone else handed in, whose latest revision the actor's Claude Code hasn't
   * reviewed yet.
   */
  async requests(actor: Actor, projectId: string): Promise<OpenReviewRequestView[]> {
    const { authz, agentReviews, tasks, users } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const theirs: { request: AgentReviewRequest; submission: Submission }[] = [];
    for (const open of await agentReviews.openRequests(projectId)) {
      if (open.submission.submittedBy === actor.userId) continue;
      const reviews = await agentReviews.reviews(open.submission.id);
      const reviewed = reviews.some(
        ({ revision, reviewerId }) =>
          revision === open.submission.currentRevision && reviewerId === actor.userId,
      );
      if (!reviewed) theirs.push(open);
    }
    if (theirs.length === 0) return [];
    const taskIds = [...new Set(theirs.map(({ submission }) => submission.taskId))];
    const userIds = [
      ...new Set(
        theirs.flatMap(({ request, submission }) => [request.requestedBy, submission.submittedBy]),
      ),
    ];
    const tasksById = new Map(
      (await tasks.getMany(projectId, taskIds)).map((task) => [task.id, task]),
    );
    const people = new Map((await users.getMany(userIds)).map((user) => [user.id, user]));
    return theirs.map(({ request, submission }) => ({
      request,
      requestedBy: people.get(request.requestedBy) ?? null,
      submission,
      // A submission goes with its task, so the task is there.
      task: tasksById.get(submission.taskId)!,
      submitter: people.get(submission.submittedBy) ?? null,
    }));
  }

  /**
   * A member's Claude Code review of a submission's latest revision, once a review was asked for:
   * a verdict, and findings that say what it found. It is advice, and holds nothing.
   *
   * @throws Validation `agent_review_invalid`
   * @throws NotFound `submission_not_found`
   * @throws Forbidden `not_allowed` or `own_submission`
   * @throws Conflict `stale_revision` or `already_reviewed`
   * @throws InvalidState `submission_closed`, `changes_requested`, `review_not_requested` or
   *   `project_done`
   */
  async review(
    actor: Actor,
    projectId: string,
    submissionId: string,
    input: AgentReviewInput,
  ): Promise<AgentReviewView> {
    const draft = parseAgentReview(input);
    const { unitOfWork, authz, agentReviews, events, ids, clock, logger, users } = this.#deps;
    const review = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'submission.agent_review', { forUpdate: true });
      const submission = await this.#submission(projectId, submissionId);
      assertAgentReviewable(
        submission,
        draft,
        actor.userId,
        await agentReviews.request(submission.id),
        await agentReviews.reviews(submission.id),
      );
      const task = await this.#task(projectId, submission.taskId);
      const posted = newAgentReview(ids.next(), submission, draft, actor.userId, clock.now());
      await agentReviews.insertReview(posted);
      await events.record({
        type: 'submission.agent_reviewed',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          submissionId: submission.id,
          taskId: task.id,
          title: task.title,
          revision: posted.revision,
          submittedBy: submission.submittedBy,
          agentReviewId: posted.id,
          verdict: posted.verdict,
          // How many findings of each severity, never their words: those are the agent's.
          findings: countBySeverity(posted),
        },
      });
      return posted;
    });
    logger.info(
      { projectId, submissionId, revision: review.revision, verdict: review.verdict },
      'agent review posted',
    );
    return { review, reviewer: await users.get(review.reviewerId) };
  }

  /**
   * A submission's request for reviews, if one was made, and its Claude Code reviews of every
   * revision, the latest first.
   *
   * @throws NotFound `submission_not_found`
   */
  async list(actor: Actor, projectId: string, submissionId: string): Promise<AgentReviewsView> {
    const { authz, agentReviews, users } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const submission = await this.#submission(projectId, submissionId);
    const request = await agentReviews.request(submission.id);
    const reviews = await agentReviews.reviews(submission.id);
    const ids = [
      ...new Set([
        ...(request === null ? [] : [request.requestedBy]),
        ...reviews.map(({ reviewerId }) => reviewerId),
      ]),
    ];
    const people = new Map(
      (ids.length === 0 ? [] : await users.getMany(ids)).map((user) => [user.id, user]),
    );
    return {
      request:
        request === null ? null : { request, requestedBy: people.get(request.requestedBy) ?? null },
      reviews: reviews.map((review) => ({
        review,
        reviewer: people.get(review.reviewerId) ?? null,
      })),
    };
  }

  async #task(projectId: string, taskId: string): Promise<Task> {
    const task = await this.#deps.tasks.get(projectId, taskId);
    if (task === null) throw taskNotFound();
    return task;
  }

  async #submission(projectId: string, submissionId: string): Promise<Submission> {
    const { submissions } = this.#deps;
    const found = isUuid(submissionId) ? await submissions.get(projectId, submissionId) : null;
    if (found === null) throw submissionNotFound();
    return found;
  }
}

function countBySeverity(review: AgentReview): Record<FindingSeverity, number> {
  const counts = Object.fromEntries(FINDING_SEVERITIES.map((severity) => [severity, 0])) as Record<
    FindingSeverity,
    number
  >;
  for (const { severity } of review.findings) counts[severity] += 1;
  return counts;
}
