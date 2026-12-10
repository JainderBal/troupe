import type { Asset } from '../domain/assets.js';
import { InvalidState, Validation } from '../domain/errors.js';
import type { EventActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { rankBetween } from '../domain/ranks.js';
import {
  assertDeliveryFiles,
  assertSubmittable,
  changeReviewPolicy,
  defaultReviewPolicy,
  type Delivery,
  type DeliveryInput,
  openSubmission,
  parseDelivery,
  type ReviewPolicy,
  type ReviewPolicyInput,
  type Revision,
  revisedSubmission,
  type Submission,
  submissionNotFound,
  type SubmissionStatus,
  submitterOwnership,
  type WithdrawReason,
  withdrawnSubmission,
} from '../domain/submissions.js';
import { moved, type Task, type TaskField, type TaskStatus, taskRef } from '../domain/tasks.js';
import type { Actor, User } from '../domain/users.js';
import { assertVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AssetRepository } from '../repositories/assets.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import { taskNotFound, type TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertAllowed, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

/**
 * The approval rule (#34), at work when what it depends on changes: who the project's owners are,
 * or how many approvals its policy asks for.
 */
export interface ApprovalSettler {
  /**
   * Approves, in the unit of work that made the change, each submission open for review whose
   * approvals already given now meet the rule.
   */
  settle(projectId: string, actor: EventActor): Promise<void>;
}

export interface SubmissionServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly submissions: SubmissionRepository;
  readonly tasks: TaskRepository;
  readonly assets: AssetRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
  /** Fewer approvals asked for may leave enough given already. */
  readonly approvals: ApprovalSettler;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A revision as people see it: what was handed in, with the files the project still holds. */
export interface RevisionView {
  readonly revision: Revision;
  /** In the order handed in; a file deleted since is left out. */
  readonly files: readonly Asset[];
}

/** A submission, with its task as it is now and whoever handed it in. */
export interface SubmissionSummary {
  readonly submission: Submission;
  readonly task: Task;
  readonly submitter: User | null;
}

/** A submission with every revision, the latest first. */
export interface SubmissionView extends SubmissionSummary {
  readonly revisions: readonly RevisionView[];
}

export interface SubmissionsInput {
  readonly status?: SubmissionStatus | null;
  readonly taskId?: string | null;
  readonly submittedBy?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/**
 * Deliveries (#33): a task's assignee hands in its work for review, by hand or through their own
 * Claude Code, and hands in a new revision when asked to change it. Handing in moves the task into
 * review, which only review moves it out of (#34); withdrawing moves it back to work. Every change
 * runs under the project's lock, so one submission at most is under way per task.
 */
export class SubmissionService {
  readonly #deps: SubmissionServiceDeps;

  constructor(deps: SubmissionServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Hands in a task's work: a new submission, open for review, and the task moves to the top of
   * `in_review`. Only its assignee does.
   *
   * @throws Validation `submission_invalid`
   * @throws NotFound `task_not_found`
   * @throws Forbidden `not_allowed` for anyone but its assignee
   * @throws InvalidState `review_not_required`, `task_done` or `project_done`
   * @throws Conflict `submission_exists`
   */
  async submit(
    actor: Actor,
    projectId: string,
    taskId: string,
    input: DeliveryInput,
  ): Promise<SubmissionView> {
    const delivery = parseDelivery(input);
    const { unitOfWork, authz, submissions } = this.#deps;
    const submission = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'submission.create', submitterOwnership(task));
      assertSubmittable(task, await submissions.active(projectId, task.id));
      return this.#open(actor, task, delivery);
    });
    return this.#view(submission);
  }

  /**
   * Hands in a new revision of a submission under way, open for review again: what owners asked
   * to change, or more. Only its submitter does. Its task moves back into review.
   *
   * @throws Validation `submission_invalid`
   * @throws NotFound `submission_not_found`
   * @throws Forbidden `not_allowed` for anyone but its submitter
   * @throws InvalidState `submission_closed`, `revision_limit` or `project_done`
   */
  async revise(
    actor: Actor,
    projectId: string,
    submissionId: string,
    input: DeliveryInput,
  ): Promise<SubmissionView> {
    const delivery = parseDelivery(input);
    const { unitOfWork, authz } = this.#deps;
    const submission = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const current = await this.#submission(projectId, submissionId);
      assertAllowed(actor, access, 'submission.create', { createdBy: current.submittedBy });
      return this.#revise(actor, await this.#task(projectId, current.taskId), current, delivery);
    });
    return this.#view(submission);
  }

  /**
   * Hands in a task's work, as its assignee's own Claude Code does: a new submission, or a new
   * revision of the one under way.
   *
   * @throws as `submit`, and as `revise` for the submission under way
   */
  async deliver(
    actor: Actor,
    projectId: string,
    taskId: string,
    input: DeliveryInput,
  ): Promise<SubmissionView> {
    const delivery = parseDelivery(input);
    const { unitOfWork, authz, submissions } = this.#deps;
    const submission = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'submission.create', submitterOwnership(task));
      // Under way, it is its assignee's: going to someone else withdraws it.
      const active = await submissions.active(projectId, task.id);
      if (active !== null) return this.#revise(actor, task, active, delivery);
      assertSubmittable(task, null);
      return this.#open(actor, task, delivery);
    });
    return this.#view(submission);
  }

  /**
   * Withdraws a submission under way: its submitter does, or an owner. A task in review goes back
   * to the top of `in_progress`.
   *
   * @throws NotFound `submission_not_found`
   * @throws Forbidden `not_allowed`, or `agent_not_allowed` for an agent
   * @throws InvalidState `submission_closed` or `project_done`
   */
  async withdraw(actor: Actor, projectId: string, submissionId: string): Promise<SubmissionView> {
    const { unitOfWork, authz, clock, logger } = this.#deps;
    const submission = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const current = await this.#submission(projectId, submissionId);
      assertAllowed(actor, access, 'submission.withdraw', { createdBy: current.submittedBy });
      const task = await this.#task(projectId, current.taskId);
      return (await withdraw(this.#deps, current, task, 'withdrawn', actor, clock.now()))
        .submission;
    });
    logger.info({ projectId, submissionId }, 'submission withdrawn');
    return this.#view(submission);
  }

  /** @throws NotFound `submission_not_found` */
  async get(actor: Actor, projectId: string, submissionId: string): Promise<SubmissionView> {
    await this.#deps.authz.require(actor, projectId, 'workspace.read');
    return this.#view(await this.#submission(projectId, submissionId));
  }

  /**
   * A page of the project's submissions, newest first: all of them, or those in a status, on a
   * task, or handed in by someone.
   *
   * @throws Validation `invalid_filter` or `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: SubmissionsInput = {},
  ): Promise<Page<SubmissionSummary>> {
    const { authz, submissions, tasks, users } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const taskId = input.taskId ?? null;
    const submittedBy = input.submittedBy ?? null;
    for (const [path, id] of [
      ['taskId', taskId],
      ['submittedBy', submittedBy],
    ] as const) {
      if (id !== null && !isUuid(id)) throw invalidFilter(path);
    }
    const page = pageRequest(input);
    const rows = await submissions.list(projectId, {
      status: input.status ?? null,
      taskId,
      submittedBy,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    const taskIds = [...new Set(listed.items.map((submission) => submission.taskId))];
    const userIds = [...new Set(listed.items.map((submission) => submission.submittedBy))];
    const tasksById = new Map(
      (taskIds.length === 0 ? [] : await tasks.getMany(projectId, taskIds)).map((task) => [
        task.id,
        task,
      ]),
    );
    const usersById = new Map(
      (userIds.length === 0 ? [] : await users.getMany(userIds)).map((user) => [user.id, user]),
    );
    return {
      ...listed,
      // A submission goes with its task, so its task is there.
      items: listed.items.map((submission) => ({
        submission,
        task: tasksById.get(submission.taskId)!,
        submitter: usersById.get(submission.submittedBy) ?? null,
      })),
    };
  }

  /** How the project's deliveries are approved (#34): Troupe's own until its owners change it. */
  async reviewPolicy(actor: Actor, projectId: string): Promise<ReviewPolicy> {
    await this.#deps.authz.require(actor, projectId, 'workspace.read');
    return this.#policy(projectId);
  }

  /**
   * Changes how the project's deliveries are approved, as of `expectedVersion`. Owners only, in
   * the web app. The same policy again changes nothing. Work whose approvals meet the new rule is
   * approved in the same unit (#34).
   *
   * @throws Forbidden `not_allowed`, or `agent_not_allowed` for an agent
   * @throws PreconditionFailed `stale_version`
   * @throws Validation `review_policy_invalid`
   * @throws InvalidState `project_done`
   */
  async setReviewPolicy(
    actor: Actor,
    projectId: string,
    input: ReviewPolicyInput,
    expectedVersion: number,
  ): Promise<ReviewPolicy> {
    const { unitOfWork, authz, submissions, memberships, approvals, events, clock, logger } =
      this.#deps;
    return unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'review_policy.update', { forUpdate: true });
      const current = await this.#policy(projectId);
      assertVersion(current.version, expectedVersion, 'review policy');
      const owners = await memberships.countOwners(projectId);
      const change = changeReviewPolicy(current, input, owners, actor.userId, clock.now());
      if (change.fields.length === 0) return current;
      await submissions.saveReviewPolicy(change.policy);
      await events.record({
        type: 'review_policy.updated',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { version: change.policy.version, fields: change.fields },
      });
      await approvals.settle(projectId, actor);
      logger.info({ projectId, version: change.policy.version }, 'review policy updated');
      return change.policy;
    });
  }

  /** Opens a submission of the task's work, and moves the task into review. */
  async #open(actor: Actor, task: Task, delivery: Delivery): Promise<Submission> {
    const { submissions, events, ids, clock, logger } = this.#deps;
    await this.#assertFiles(actor, task.projectId, delivery);
    const at = clock.now();
    const { submission, revision } = openSubmission(
      task,
      delivery,
      { id: ids.next(), userId: actor.userId, via: actor.via },
      at,
    );
    await submissions.insert(submission, revision);
    await events.record({
      type: 'submission.opened',
      projectId: task.projectId,
      actor,
      audience: { kind: 'members' },
      payload: deliveryPayload(submission, task),
    });
    await placeTask(this.#deps, task, 'in_review', actor, at);
    logger.info(
      { projectId: task.projectId, submissionId: submission.id, taskId: task.id },
      'submission opened',
    );
    return submission;
  }

  /** Adds a revision to a submission under way, and moves its task back into review. */
  async #revise(
    actor: Actor,
    task: Task,
    current: Submission,
    delivery: Delivery,
  ): Promise<Submission> {
    const { submissions, events, clock, logger } = this.#deps;
    const at = clock.now();
    const { submission, revision } = revisedSubmission(current, task, delivery, actor.via, at);
    await this.#assertFiles(actor, task.projectId, delivery);
    await submissions.update(submission, revision);
    await events.record({
      type: 'submission.revised',
      projectId: task.projectId,
      actor,
      audience: { kind: 'members' },
      payload: deliveryPayload(submission, task),
    });
    await placeTask(this.#deps, task, 'in_review', actor, at);
    logger.info(
      { projectId: task.projectId, submissionId: submission.id, revision: revision.number },
      'submission revised',
    );
    return submission;
  }

  /** Checks a delivery's files: the project's, complete, and no videos. */
  async #assertFiles(actor: Actor, projectId: string, delivery: Delivery): Promise<void> {
    if (delivery.assetIds.length === 0) return;
    const { assets } = this.#deps;
    const ready = await assets.getReady(projectId, delivery.assetIds);
    const found = new Set(ready.map(({ id }) => id));
    const pendingOwn = new Set<string>();
    for (const id of delivery.assetIds) {
      if (found.has(id)) continue;
      const asset = await assets.get(projectId, id);
      const own = asset?.scope === 'project' && asset.addedBy === actor.userId;
      if (own && asset.status === 'pending') pendingOwn.add(id);
    }
    assertDeliveryFiles(delivery.assetIds, ready, pendingOwn);
  }

  async #view(submission: Submission): Promise<SubmissionView> {
    const { submissions, assets, users } = this.#deps;
    const task = await this.#task(submission.projectId, submission.taskId);
    const submitter = await users.get(submission.submittedBy);
    const revisions = await submissions.revisions(submission.id);
    const ids = [...new Set(revisions.flatMap(({ assetIds }) => assetIds))];
    const files = ids.length === 0 ? [] : await assets.getReady(submission.projectId, ids);
    const byId = new Map(files.map((file) => [file.id, file]));
    return {
      submission,
      task,
      submitter,
      revisions: revisions.map((revision) => ({
        revision,
        files: revision.assetIds.flatMap((id) => byId.get(id) ?? []),
      })),
    };
  }

  async #task(projectId: string, taskId: string): Promise<Task> {
    const task = isUuid(taskId) ? await this.#deps.tasks.get(projectId, taskId) : null;
    if (task === null) throw taskNotFound();
    return task;
  }

  async #submission(projectId: string, submissionId: string): Promise<Submission> {
    const { submissions } = this.#deps;
    const found = isUuid(submissionId) ? await submissions.get(projectId, submissionId) : null;
    if (found === null) throw submissionNotFound();
    return found;
  }

  async #policy(projectId: string): Promise<ReviewPolicy> {
    return (await this.#deps.submissions.reviewPolicy(projectId)) ?? defaultReviewPolicy(projectId);
  }
}

export type TaskSubmissionsDeps = Pick<
  SubmissionServiceDeps,
  'submissions' | 'tasks' | 'events' | 'clock' | 'logger'
>;

/**
 * What a task's changes do to the work handed in on it (#33), in the unit of work that makes
 * them. A task that goes to someone else, or no longer needs review, has its submission under way
 * withdrawn, as has a member who leaves; a task with work under review or approved stays. The
 * board and memberships call it.
 */
export class TaskSubmissions {
  readonly #deps: TaskSubmissionsDeps;

  constructor(deps: TaskSubmissionsDeps) {
    this.#deps = deps;
  }

  /**
   * After a task's fields changed: a new assignee, or a review lifted, withdraws the submission
   * under way, and a task in review goes back to work.
   *
   * @returns the task as it is now
   */
  async afterChange(task: Task, fields: readonly TaskField[], actor: EventActor): Promise<Task> {
    const reason: WithdrawReason | null = fields.includes('assigneeId')
      ? 'reassigned'
      : fields.includes('requiresReview') && !task.requiresReview
        ? 'review_waived'
        : null;
    if (reason === null) return task;
    const { submissions, clock, logger } = this.#deps;
    const active = await submissions.active(task.projectId, task.id);
    if (active === null) return task;
    const result = await withdraw(this.#deps, active, task, reason, actor, clock.now());
    logger.info(
      { projectId: task.projectId, submissionId: active.id, reason },
      'submission withdrawn',
    );
    return result.task;
  }

  /**
   * Refuses to delete a task with work under review or approved: what was handed in, and what it
   * earns (#40), stays.
   *
   * @throws InvalidState `task_has_submission`
   */
  async assertDeletable(task: Task): Promise<void> {
    if (await this.#deps.submissions.hasKept(task.projectId, task.id)) {
      throw new InvalidState(
        'task_has_submission',
        `${taskRef(task)} has work handed in for review or approved, so it stays. Withdraw work ` +
          'under review first.',
      );
    }
  }

  /** Withdraws everything a member who leaves the project has under way. */
  async withdrawLeaver(projectId: string, userId: string, actor: EventActor): Promise<void> {
    const { submissions, tasks, clock } = this.#deps;
    const at = clock.now();
    for (const submission of await submissions.activeBy(projectId, userId)) {
      // A submission goes with its task, so the task is there.
      const task = (await tasks.get(projectId, submission.taskId))!;
      await withdraw(this.#deps, submission, task, 'submitter_left', actor, at);
    }
  }
}

/**
 * Withdraws a submission under way, and moves its task, in review, back to the top of
 * `in_progress`. A task whose changes were asked for is at work already, and stays where it is.
 */
async function withdraw(
  deps: Pick<SubmissionServiceDeps, 'submissions' | 'tasks' | 'events'>,
  current: Submission,
  task: Task,
  reason: WithdrawReason,
  actor: EventActor,
  at: Date,
): Promise<{ readonly submission: Submission; readonly task: Task }> {
  const submission = withdrawnSubmission(current, reason, at);
  await deps.submissions.update(submission);
  await deps.events.record({
    type: 'submission.withdrawn',
    projectId: submission.projectId,
    actor,
    audience: { kind: 'members' },
    payload: {
      submissionId: submission.id,
      taskId: task.id,
      title: task.title,
      submittedBy: submission.submittedBy,
      reason,
    },
  });
  const placed =
    task.status === 'in_review' ? await placeTask(deps, task, 'in_progress', actor, at) : task;
  return { submission, task: placed };
}

/**
 * Puts a task at the top of a column for its review, past the board's own rules, which keep
 * `in_review`, and moving out of it, for this (#33, #34): `task.moved`, as on the board. A task in
 * that column already stays.
 */
export async function placeTask(
  deps: Pick<SubmissionServiceDeps, 'tasks' | 'events'>,
  task: Task,
  to: TaskStatus,
  actor: EventActor,
  at: Date,
): Promise<Task> {
  if (task.status === to) return task;
  const next = await deps.tasks.nextRank(task.projectId, to, null, task.id);
  const placed = moved(
    task,
    { status: to, rank: rankBetween(null, next), blockedReason: null },
    at,
  );
  await deps.tasks.update(placed);
  await deps.events.record({
    type: 'task.moved',
    projectId: task.projectId,
    actor,
    audience: { kind: 'members' },
    payload: { taskId: task.id, title: task.title, from: task.status, to },
  });
  return placed;
}

/** What `submission.opened` and `submission.revised` say: which work, by whom, which revision. */
function deliveryPayload(submission: Submission, task: Task) {
  return {
    submissionId: submission.id,
    taskId: task.id,
    title: task.title,
    revision: submission.currentRevision,
    submittedBy: submission.submittedBy,
    deliverableKey: submission.deliverableKey,
  };
}

function invalidFilter(path: 'taskId' | 'submittedBy'): Validation {
  return new Validation('invalid_filter', 'The filter is not valid.', [
    { path, message: 'Use an id.' },
  ]);
}
