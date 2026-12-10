import { assertUnblocked } from '../domain/checks.js';
import { type EventActor, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import {
  type ApprovalRule,
  approvalRule,
  approvalsOf,
  approvedSubmission,
  type ApprovedDelivery,
  assertReviewable,
  changesRequestedSubmission,
  type DeliverableProgress,
  deliverableProgress,
  isApproved,
  newReview,
  parseReview,
  type Review,
  type ReviewInput,
} from '../domain/reviews.js';
import { defaultReviewPolicy, type Submission, submissionNotFound } from '../domain/submissions.js';
import type { Task } from '../domain/tasks.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import { taskNotFound, type TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import type { Authz } from './authz.js';
import type { Checks } from './checks.js';
import type { EventRecorder } from './events.js';
import { placeTask, type SubmissionSummary } from './submissions.js';

export type ApprovalsDeps = Pick<
  ReviewServiceDeps,
  'submissions' | 'tasks' | 'memberships' | 'checks' | 'events' | 'clock' | 'logger'
>;

/**
 * The approval rule at work (#34). It approves a submission once enough owners approved its latest
 * revision: on the approval that meets the rule, and when the owners, the policy, the agreement or
 * an escalation change so that the approvals already given meet it. Nothing waits on approvals
 * that can no longer come. While the rule checks hold a revision (#35), it waits for its
 * submitter's escalation.
 */
export class Approvals {
  readonly #deps: ApprovalsDeps;

  constructor(deps: ApprovalsDeps) {
    this.#deps = deps;
  }

  /** The rule for a submission now: its project's policy and owners, and its submitter. */
  async ruleFor(submission: Pick<Submission, 'projectId' | 'submittedBy'>): Promise<ApprovalRule> {
    return (await this.#rules(submission.projectId))(submission.submittedBy);
  }

  /**
   * Approves a submission: closed, its task done, as Troupe on behalf of `actor`, and its part
   * delivered. `submission.approved` names whose approvals approved it, and the blocking findings
   * it overrode once its submitter escalated it (#35).
   */
  async approve(
    current: Submission,
    task: Task,
    approval: {
      readonly approvedBy: readonly string[];
      readonly selfApproval: boolean;
      readonly reviewId: string | null;
      readonly overrode: readonly string[];
    },
    actor: EventActor,
    at: Date,
  ): Promise<{ readonly submission: Submission; readonly task: Task }> {
    const { submissions, events, logger } = this.#deps;
    const submission = approvedSubmission(current, at);
    await submissions.update(submission);
    await events.record({
      type: 'submission.approved',
      projectId: submission.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        ...reviewedPayload(submission, task),
        deliverableKey: submission.deliverableKey,
        approvedBy: [...approval.approvedBy],
        selfApproval: approval.selfApproval,
        reviewId: approval.reviewId,
        overrode: [...approval.overrode],
      },
    });
    const placed = await placeTask(this.#deps, task, 'done', systemActor(actor.userId), at);
    logger.info(
      { projectId: submission.projectId, submissionId: submission.id, taskId: task.id },
      'submission approved',
    );
    return { submission, task: placed };
  }

  /**
   * Approves, in the unit of work that changed the project's owners, its review policy or its
   * agreement, or escalated work, each submission open for review whose approvals now meet the
   * rule and that the checks don't hold, as Troupe on behalf of `actor`: an owner who left or
   * stepped down, fewer approvals asked for, an agreement with the work's deliverable, or an
   * escalation may leave enough already.
   */
  async settle(projectId: string, actor: EventActor): Promise<void> {
    const { submissions, tasks, checks, clock } = this.#deps;
    const open = await submissions.open(projectId);
    if (open.length === 0) return;
    const ruleFor = await this.#rules(projectId);
    const checksOf = await checks.forProject(projectId);
    const at = clock.now();
    for (const submission of open) {
      const rule = ruleFor(submission.submittedBy);
      const reviews = await submissions.reviews(submission.id);
      const approvedBy = approvalsOf(rule, reviews, submission.currentRevision);
      if (!isApproved(rule, approvedBy)) continue;
      // A submission goes with its task, so the task is there.
      const task = (await tasks.get(projectId, submission.taskId))!;
      const checked = await checksOf(submission, task);
      if (checked.held) continue;
      await this.approve(
        submission,
        task,
        {
          approvedBy,
          selfApproval: rule.selfApproval,
          reviewId: null,
          overrode: checked.blocking,
        },
        systemActor(actor.userId),
        at,
      );
    }
  }

  /** The project's rule as it stands, for any submitter. */
  async #rules(projectId: string): Promise<(submitterId: string) => ApprovalRule> {
    const { submissions, memberships } = this.#deps;
    const policy = (await submissions.reviewPolicy(projectId)) ?? defaultReviewPolicy(projectId);
    const owners = (await memberships.list(projectId))
      .filter(({ membership }) => membership.role === 'owner')
      .map(({ user }) => user.id);
    return (submitterId) => approvalRule(policy, owners, submitterId);
  }
}

export interface ReviewServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly submissions: SubmissionRepository;
  readonly tasks: TaskRepository;
  readonly memberships: MembershipRepository;
  readonly agreements: AgreementRepository;
  readonly users: UserRepository;
  readonly checks: Checks;
  readonly approvals: Approvals;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A review, with whoever gave it. */
export interface ReviewView {
  readonly review: Review;
  readonly reviewer: User | null;
}

/** Where the approval of a submission open for review stands. */
export interface ApprovalView {
  /** Its latest revision, which approvals are for. */
  readonly revision: number;
  /** How many approvals approve it. */
  readonly required: number;
  /** Whether its submitter approves it, as the project's only owner. */
  readonly selfApproval: boolean;
  /** Whose approvals of the latest revision count, in the order given. */
  readonly approvedBy: readonly User[];
  /** The owners whose approvals would count and who haven't given one. */
  readonly waitingOn: readonly User[];
}

/** What a review did: the submission as it is now, and where its approval stands if still open. */
export interface ReviewOutcome {
  readonly review: ReviewView;
  readonly submission: SubmissionSummary;
  readonly approval: ApprovalView | null;
}

/** A submission's reviews, the latest first, and where its approval stands if open. */
export interface ReviewsView {
  readonly reviews: readonly ReviewView[];
  readonly approval: ApprovalView | null;
}

/** Approved work that counts towards a deliverable, with its task and who handed it in. */
export interface DeliveredWork extends ApprovedDelivery {
  readonly task: Task;
  readonly submitter: User | null;
}

/** How far one agreed deliverable is, with the approved work that counts towards it. */
export interface DeliverableView extends Omit<DeliverableProgress, 'approved'> {
  readonly approved: readonly DeliveredWork[];
}

/** A member's agreed parts, and how far each is. */
export interface MemberProgressView {
  readonly userId: string;
  readonly member: User | null;
  readonly deliverables: readonly DeliverableView[];
  readonly complete: boolean;
}

/** The agreement in force, and each member's progress on what it asks of them. */
export interface DeliverablesView {
  readonly agreement: { readonly id: string; readonly version: number } | null;
  readonly members: readonly MemberProgressView[];
}

/**
 * Reviews (#34): owners approve the work members hand in, or ask for changes, by hand in the web
 * app. Every review runs under the project's lock, so two approvals at once are counted one after
 * the other and a submission is approved exactly once.
 */
export class ReviewService {
  readonly #deps: ReviewServiceDeps;

  constructor(deps: ReviewServiceDeps) {
    this.#deps = deps;
  }

  /**
   * An owner's review of a submission's latest revision. Asking for changes sends it back: its
   * task moves to the top of `in_progress`, for its submitter to hand in a new revision. An
   * approval that meets the rule approves it: its task moves to `done` and its part counts as
   * delivered. Both moves are Troupe's, on the reviewer's behalf. While the rule checks find
   * something blocking in the revision (#35), approving it waits for its submitter to escalate
   * it; asking for changes never waits.
   *
   * @throws Validation `review_invalid`
   * @throws NotFound `submission_not_found`
   * @throws Forbidden `not_allowed`, `agent_not_allowed` for an agent, `own_submission` or
   *   `self_approval_off`
   * @throws Conflict `stale_revision` or `already_approved`
   * @throws InvalidState `submission_closed`, `changes_requested`, `blocking_findings` or
   *   `project_done`
   */
  async review(
    actor: Actor,
    projectId: string,
    submissionId: string,
    input: ReviewInput,
  ): Promise<ReviewOutcome> {
    const request = parseReview(input);
    const { unitOfWork, authz, submissions, checks, approvals, events, ids, clock, logger } =
      this.#deps;
    const result = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'submission.review', { forUpdate: true });
      const current = await this.#submission(projectId, submissionId);
      const rule = await approvals.ruleFor(current);
      const before = await submissions.reviews(current.id);
      assertReviewable(current, request, actor.userId, rule, before);
      const task = await this.#task(projectId, current.taskId);
      const checked = request.decision === 'approve' ? await checks.of(current, task) : null;
      if (checked !== null) assertUnblocked(checked.blocking, checked.escalation !== null);
      const at = clock.now();
      const review = newReview(ids.next(), current, request, actor.userId, at);
      await submissions.insertReview(review);

      if (review.decision === 'request_changes') {
        const sentBack = changesRequestedSubmission(current, at);
        await submissions.update(sentBack);
        await events.record({
          type: 'submission.changes_requested',
          projectId,
          actor,
          audience: { kind: 'members' },
          payload: { ...reviewedPayload(sentBack, task), reviewId: review.id },
        });
        const placed = await placeTask(
          this.#deps,
          task,
          'in_progress',
          systemActor(actor.userId),
          at,
        );
        return { review, submission: sentBack, task: placed };
      }

      const approvedBy = approvalsOf(rule, [review, ...before], current.currentRevision);
      if (isApproved(rule, approvedBy)) {
        const approved = await approvals.approve(
          current,
          task,
          {
            approvedBy,
            selfApproval: review.selfApproval,
            reviewId: review.id,
            // Only escalated work gets here with blocking findings: approving it overrides them.
            overrode: checked?.blocking ?? [],
          },
          actor,
          at,
        );
        return { review, ...approved };
      }
      await events.record({
        type: 'submission.approval_added',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          ...reviewedPayload(current, task),
          reviewId: review.id,
          approvals: approvedBy.length,
          required: rule.required,
        },
      });
      return { review, submission: current, task };
    });
    logger.info(
      {
        projectId,
        submissionId,
        decision: result.review.decision,
        status: result.submission.status,
      },
      'submission reviewed',
    );
    const { users } = this.#deps;
    const submitter = await users.get(result.submission.submittedBy);
    return {
      review: { review: result.review, reviewer: await users.get(result.review.reviewerId) },
      submission: { submission: result.submission, task: result.task, submitter },
      approval: await this.#approval(result.submission),
    };
  }

  /**
   * A submission's reviews, the latest first, and where its approval stands while it is open.
   *
   * @throws NotFound `submission_not_found`
   */
  async reviews(actor: Actor, projectId: string, submissionId: string): Promise<ReviewsView> {
    const { authz, submissions, users } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const submission = await this.#submission(projectId, submissionId);
    const reviews = await submissions.reviews(submission.id);
    const ids = [...new Set(reviews.map(({ reviewerId }) => reviewerId))];
    const people = new Map(
      (ids.length === 0 ? [] : await users.getMany(ids)).map((user) => [user.id, user]),
    );
    return {
      reviews: reviews.map((review) => ({
        review,
        reviewer: people.get(review.reviewerId) ?? null,
      })),
      approval: await this.#approval(submission),
    };
  }

  /**
   * Each member's progress on the agreement in force: their deliverables, and the approved work
   * that counts towards each (#40 reads it to tell whose shares are earned). Before any agreement,
   * there is none.
   */
  async deliverables(actor: Actor, projectId: string): Promise<DeliverablesView> {
    const { authz, agreements, submissions, tasks, users } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const agreement = await agreements.current(projectId);
    if (agreement === null) return { agreement: null, members: [] };
    const progress = deliverableProgress(
      agreement.deliverables,
      await submissions.approved(projectId),
    );
    const counted = progress.flatMap(({ deliverables }) =>
      deliverables.flatMap(({ approved }) => approved),
    );
    const taskIds = [...new Set(counted.map(({ submission }) => submission.taskId))];
    const userIds = [
      ...new Set([
        ...progress.map(({ userId }) => userId),
        ...counted.map(({ submission }) => submission.submittedBy),
      ]),
    ];
    const tasksById = new Map(
      (taskIds.length === 0 ? [] : await tasks.getMany(projectId, taskIds)).map((task) => [
        task.id,
        task,
      ]),
    );
    const people = new Map(
      (userIds.length === 0 ? [] : await users.getMany(userIds)).map((user) => [user.id, user]),
    );
    return {
      agreement: { id: agreement.id, version: agreement.version },
      members: progress.map((member) => ({
        userId: member.userId,
        member: people.get(member.userId) ?? null,
        complete: member.complete,
        deliverables: member.deliverables.map((part) => ({
          ...part,
          approved: part.approved.map((work) => ({
            ...work,
            // An approved submission's task stays (#33), so it is there.
            task: tasksById.get(work.submission.taskId)!,
            submitter: people.get(work.submission.submittedBy) ?? null,
          })),
        })),
      })),
    };
  }

  /** Where the approval of a submission open for review stands; null once it is not open. */
  async #approval(submission: Submission): Promise<ApprovalView | null> {
    if (submission.status !== 'open') return null;
    const { approvals, submissions, users } = this.#deps;
    const rule = await approvals.ruleFor(submission);
    const approvedBy = approvalsOf(
      rule,
      await submissions.reviews(submission.id),
      submission.currentRevision,
    );
    const ids = [...new Set([...rule.approverIds, ...approvedBy])];
    const people = new Map(
      (ids.length === 0 ? [] : await users.getMany(ids)).map((user) => [user.id, user]),
    );
    const known = (id: string) => people.get(id) ?? [];
    return {
      revision: submission.currentRevision,
      required: rule.required,
      selfApproval: rule.selfApproval,
      approvedBy: approvedBy.flatMap(known),
      waitingOn: rule.approverIds.filter((id) => !approvedBy.includes(id)).flatMap(known),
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

/** What every review event says: which work, whose, and which revision was reviewed. */
function reviewedPayload(submission: Submission, task: Task) {
  return {
    submissionId: submission.id,
    taskId: task.id,
    title: task.title,
    revision: submission.currentRevision,
    submittedBy: submission.submittedBy,
  };
}
