import type { Agreement } from '../domain/agreements.js';
import { type FieldError, Validation } from '../domain/errors.js';
import type { EventActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import { isRank, rankBetween } from '../domain/ranks.js';
import { isIsoDate, type Deliverable } from '../domain/terms.js';
import {
  assertManualMove,
  blockedReasonFor,
  changed,
  moved,
  OPEN_STATUSES,
  parseTaskFields,
  type Task,
  type TaskFields,
  type TaskKind,
  type TaskStatus,
  taskOwnership,
  UNASSIGNED,
} from '../domain/tasks.js';
import { cleanLine } from '../domain/text.js';
import { type Actor, reaches } from '../domain/users.js';
import { assertVersion, FIRST_VERSION } from '../domain/versioning.js';
import { inWorkspace } from '../domain/policies.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { OpsRepository } from '../repositories/ops.js';
import type { MembershipRepository } from '../repositories/projects.js';
import {
  type AssignedTask,
  type BoardPosition,
  type DuePosition,
  NO_DUE_DATE,
  type TaskRepository,
  taskNotFound,
} from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertAllowed, type Authz, projectNotFound } from './authz.js';
import type { EventRecorder } from './events.js';
import type { TaskSubmissions } from './submissions.js';
import { checklistPayload } from './ops.js';

export interface TaskServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly tasks: TaskRepository;
  readonly memberships: MembershipRepository;
  readonly agreements: AgreementRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  /** What changing or deleting a task does to the work handed in on it (#33). */
  readonly submissions: TaskSubmissions;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

export type NewTaskInput = TaskFields & {
  readonly title: string;
  /** The column it starts in: `todo` when left out. */
  readonly status?: TaskStatus;
};

export interface MoveInput {
  /** The column it goes to: its own to reorder it. */
  readonly status: TaskStatus;
  /** The task in that column it goes after; null puts it first. */
  readonly afterId: string | null;
  /** Why it is blocked: needed to move a task into `blocked`, ignored elsewhere. */
  readonly blockedReason?: string | null;
}

export interface BoardInput {
  readonly status?: TaskStatus | null;
  /** A member's id, or `none` for tasks nobody is assigned to. */
  readonly assigneeId?: string | null;
  readonly kind?: TaskKind | null;
  readonly label?: string | null;
  /** Only tasks due before this date (`YYYY-MM-DD`). */
  readonly dueBefore?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface MyTasksInput {
  /** One project's tasks only. */
  readonly projectId?: string | null;
  /** One status only; left out, every status but `done`. */
  readonly status?: TaskStatus | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** One of the actor's agreed deliverables, with the tasks that work towards it. */
export interface LaneDeliverable {
  readonly deliverable: Deliverable;
  /** Everyone's tasks linked to it, in board order, done ones too. */
  readonly tasks: readonly Task[];
}

/** "My lane" (#19): everything in a project that is the actor's to do. */
export interface Lane {
  /** Their open tasks, soonest due first: at most `LANE_TASK_LIMIT`. */
  readonly tasks: readonly Task[];
  /** Whether they have more open tasks than the lane shows (`/me/tasks` lists them all). */
  readonly moreTasks: boolean;
  /** The current agreement, or null before the terms are agreed. */
  readonly agreement: Pick<Agreement, 'id' | 'version'> | null;
  /** What they agreed to deliver under it, in the agreed order. */
  readonly deliverables: readonly LaneDeliverable[];
}

export const LANE_TASK_LIMIT = 100;

function taskInvalid(error: FieldError): Validation {
  return new Validation('task_invalid', error.message, [error]);
}

function invalidFilter(path: string, message: string): Validation {
  return new Validation('invalid_filter', 'The filter is not valid.', [{ path, message }]);
}

function boardPosition(values: readonly CursorValue[]): BoardPosition {
  const [rank, id] = values;
  if (values.length !== 2 || typeof rank !== 'string' || typeof id !== 'string') {
    throw invalidCursor();
  }
  if (!isRank(rank) || !isUuid(id)) throw invalidCursor();
  return { rank, id };
}

function duePosition(values: readonly CursorValue[]): DuePosition {
  const [dueDate, id] = values;
  if (values.length !== 2 || typeof dueDate !== 'string' || typeof id !== 'string') {
    throw invalidCursor();
  }
  if (!isIsoDate(dueDate) || !isUuid(id)) throw invalidCursor();
  return { dueDate, id };
}

/**
 * The board (#19): each project's tasks, in columns by status and ordered by rank, and each
 * member's view of what is theirs. Every change runs under the project's row lock, so ranks never
 * collide and an assignee is a member when the change commits.
 */
export class TaskService {
  readonly #deps: TaskServiceDeps;

  constructor(deps: TaskServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Adds a task at the end of its column. Any member may; the assignee must be a member, and a
   * linked deliverable one of the current agreement's.
   *
   * @throws Validation `task_invalid`
   * @throws InvalidState `submission_required` or `review_required` for a task made in review or
   *   done that needs review
   */
  async create(actor: Actor, projectId: string, input: NewTaskInput): Promise<Task> {
    const fields = parseTaskFields({ ...input, title: input.title ?? '' });
    const status = input.status ?? 'todo';
    const requiresReview = fields.requiresReview ?? false;
    if (fields.blockedReason !== undefined && status !== 'blocked') {
      throw taskInvalid({
        path: 'blockedReason',
        code: 'task_not_blocked',
        message: 'Only a blocked task has a reason.',
      });
    }
    const blockedReason = fields.blockedReason ?? null;
    // A new task starts where a move from `todo` could take it.
    assertManualMove({ status: 'todo', requiresReview }, status, blockedReason);

    const { unitOfWork, authz, tasks, events, ids, clock, logger } = this.#deps;
    const task = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'task.create', { forUpdate: true });
      await this.#assertAssignee(projectId, fields.assigneeId ?? null);
      await this.#assertDeliverable(projectId, fields.deliverableKey ?? null);
      const now = clock.now();
      const created: Task = {
        id: ids.next(),
        projectId,
        number: await tasks.nextNumber(projectId),
        title: fields.title!,
        description: fields.description ?? null,
        kind: fields.kind ?? 'work',
        assigneeId: fields.assigneeId ?? null,
        dueDate: fields.dueDate ?? null,
        status,
        blockedReason,
        doneAt: status === 'done' ? now : null,
        priority: fields.priority ?? 'normal',
        labels: fields.labels ?? [],
        rank: rankBetween(await tasks.lastRank(projectId, status), null),
        deliverableKey: fields.deliverableKey ?? null,
        requiresReview,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        version: FIRST_VERSION,
      };
      await tasks.insert(created);
      await events.record({
        type: 'task.created',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          taskId: created.id,
          title: created.title,
          status,
          assigneeId: created.assigneeId,
        },
      });
      return created;
    });
    logger.info({ projectId, taskId: task.id }, 'task created');
    return task;
  }

  /** One task of the project. */
  async get(actor: Actor, projectId: string, taskId: string): Promise<Task> {
    await this.#deps.authz.require(actor, projectId, 'workspace.read');
    return this.#task(projectId, taskId);
  }

  /**
   * A page of the board, in rank order (a column at a time with `status`), optionally of one
   * assignee (or nobody), kind or label, or due before a date.
   *
   * @throws Validation `invalid_filter` or `invalid_cursor`
   */
  async list(actor: Actor, projectId: string, input: BoardInput = {}): Promise<Page<Task>> {
    const assignee = input.assigneeId ?? null;
    if (assignee !== null && assignee !== UNASSIGNED && !isUuid(assignee)) {
      throw invalidFilter('assigneeId', 'Use the id of a member, or none.');
    }
    const label = input.label === undefined || input.label === null ? null : cleanLine(input.label);
    if (label === '') throw invalidFilter('label', 'Name a label.');
    const dueBefore = input.dueBefore ?? null;
    if (dueBefore !== null && !isIsoDate(dueBefore)) {
      throw invalidFilter('dueBefore', 'Use a date such as 2026-05-01.');
    }
    await this.#deps.authz.require(actor, projectId, 'workspace.read');
    const page = pageRequest(input);
    const rows = await this.#deps.tasks.list(projectId, {
      status: input.status ?? null,
      assignee,
      kind: input.kind ?? null,
      label: label?.toLowerCase() ?? null,
      dueBefore,
      after: page.after === null ? null : boardPosition(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, (task) => [task.rank, task.id]);
  }

  /**
   * Changes a task's fields, against the version the actor last loaded. Members change the tasks
   * they created or are assigned to; only owners lift the review a task needs. A new assignee, or a
   * review lifted, withdraws the work handed in (#33), and a task in review goes back to work.
   *
   * @throws PreconditionFailed `stale_version`
   * @throws Validation `task_invalid`
   * @throws InvalidState `task_not_blocked` for a reason on a task that is not blocked
   */
  async update(
    actor: Actor,
    projectId: string,
    taskId: string,
    expectedVersion: number,
    input: TaskFields,
  ): Promise<Task> {
    const fields = parseTaskFields(input);
    const { unitOfWork, authz, tasks, events, submissions, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      assertVersion(task.version, expectedVersion, 'task');
      const change = changed(task, fields, clock.now());
      if (change.fields.length === 0) return change;
      if (change.fields.includes('requiresReview') && !change.task.requiresReview) {
        assertAllowed(actor, access, 'task.waive_review');
      }
      if (change.fields.includes('assigneeId')) {
        await this.#assertAssignee(projectId, change.task.assigneeId);
      }
      if (change.fields.includes('deliverableKey')) {
        await this.#assertDeliverable(projectId, change.task.deliverableKey);
      }
      await tasks.update(change.task);
      await events.record({
        type: 'task.updated',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          taskId: task.id,
          title: change.task.title,
          fields: change.fields,
          assigneeId: change.task.assigneeId,
        },
      });
      const now = await submissions.afterChange(change.task, change.fields, actor);
      return { task: now, fields: change.fields };
    });
    if (result.fields.length > 0) {
      logger.info({ projectId, taskId, fields: result.fields }, 'task updated');
    }
    return result.task;
  }

  /**
   * Puts a task in a column, after another task there or first. Moving to another column is
   * `task.moved`; a new place in the same column is `task.reordered`, which the activity feed
   * leaves out. A task already in that place is left as it is.
   *
   * @throws Validation `task_invalid` (`position_invalid`, `blocked_reason_required`)
   * @throws InvalidState `task_in_review`, `submission_required` or `review_required`
   */
  async move(actor: Actor, projectId: string, taskId: string, input: MoveInput): Promise<Task> {
    const { status: to, afterId } = input;
    const given = blockedReasonFor(to, input.blockedReason);
    const { unitOfWork, authz, tasks, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      // Staying blocked keeps the reason, unless a new one is given.
      const reason = given ?? (to === 'blocked' ? task.blockedReason : null);
      assertManualMove(task, to, reason);

      const before = afterId === null ? null : await this.#rankAfter(projectId, task, to, afterId);
      const next = await tasks.nextRank(projectId, to, before, task.id);
      const inPlace =
        task.status === to &&
        (before === null || task.rank > before) &&
        (next === null || task.rank < next) &&
        reason === task.blockedReason;
      if (inPlace) return { task, from: task.status, changed: false };

      const updated = moved(
        task,
        { status: to, rank: rankBetween(before, next), blockedReason: reason },
        clock.now(),
      );
      await tasks.update(updated);
      await events.record(
        task.status === to
          ? {
              type: 'task.reordered',
              projectId,
              actor,
              audience: { kind: 'members' },
              payload: { taskId: task.id, status: to },
            }
          : {
              type: 'task.moved',
              projectId,
              actor,
              audience: { kind: 'members' },
              payload: { taskId: task.id, title: task.title, from: task.status, to },
            },
      );
      return { task: updated, from: task.status, changed: true };
    });
    if (result.changed) {
      logger.info({ projectId, taskId, from: result.from, to }, 'task moved');
    }
    return result.task;
  }

  /**
   * Deletes a task. Members delete the tasks they created; owners any task. A task with work under
   * review or approved stays (#33).
   *
   * @throws NotFound `task_not_found`
   * @throws InvalidState `task_has_submission`
   */
  async delete(actor: Actor, projectId: string, taskId: string): Promise<void> {
    const { unitOfWork, authz, tasks, events, submissions, logger } = this.#deps;
    await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'task.delete', { createdBy: task.createdBy });
      await submissions.assertDeletable(task);
      await tasks.delete(projectId, task.id);
      await events.record({
        type: 'task.deleted',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { taskId: task.id, title: task.title },
      });
    });
    logger.info({ projectId, taskId }, 'task deleted');
  }

  /**
   * A page of the tasks assigned to the actor across the projects they are in (and that are not
   * done), soonest due first, undated last. Open tasks unless a status is given.
   *
   * @throws Validation `invalid_filter` or `invalid_cursor`
   */
  async listMine(actor: Actor, input: MyTasksInput = {}): Promise<Page<AssignedTask>> {
    const asked = input.projectId ?? null;
    if (asked !== null && !isUuid(asked)) {
      throw invalidFilter('projectId', 'Use the id of a project.');
    }
    // An agent token limited to a project (#26) sees that project's tasks only.
    if (asked !== null && !reaches(actor, asked)) throw projectNotFound();
    const projectId = asked ?? actor.projectId ?? null;
    const page = pageRequest(input);
    const status = input.status ?? null;
    const rows = await this.#deps.tasks.listAssigned(actor.userId, {
      projectId,
      statuses: status === null ? OPEN_STATUSES : [status],
      after: page.after === null ? null : duePosition(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, ({ task }) => [task.dueDate ?? NO_DUE_DATE, task.id]);
  }

  /** The actor's lane in a project: their open tasks, and their agreed deliverables. */
  async lane(actor: Actor, projectId: string): Promise<Lane> {
    const { authz, tasks, agreements } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const mine = await tasks.listAssigned(actor.userId, {
      projectId,
      statuses: OPEN_STATUSES,
      after: null,
      limit: LANE_TASK_LIMIT,
    });
    const agreement = await agreements.current(projectId);
    const deliverables = (agreement?.deliverables ?? []).filter(
      (deliverable) => deliverable.userId === actor.userId,
    );
    const linked = await tasks.listLinked(
      projectId,
      deliverables.map(({ key }) => key),
    );
    return {
      tasks: mine.slice(0, LANE_TASK_LIMIT).map(({ task }) => task),
      moreTasks: mine.length > LANE_TASK_LIMIT,
      agreement: agreement === null ? null : { id: agreement.id, version: agreement.version },
      deliverables: deliverables.map((deliverable) => ({
        deliverable,
        tasks: linked.filter((task) => task.deliverableKey === deliverable.key),
      })),
    };
  }

  async #task(projectId: string, taskId: string): Promise<Task> {
    const task = isUuid(taskId) ? await this.#deps.tasks.get(projectId, taskId) : null;
    if (task === null) throw taskNotFound();
    return task;
  }

  /** The rank of the task to go after: another task, in the column the move goes to. */
  async #rankAfter(projectId: string, task: Task, to: TaskStatus, afterId: string) {
    const after =
      afterId !== task.id && isUuid(afterId)
        ? await this.#deps.tasks.get(projectId, afterId)
        : null;
    if (after === null || after.status !== to) {
      throw taskInvalid({
        path: 'afterId',
        code: 'position_invalid',
        message: 'Put the task after another task in the column it goes to.',
      });
    }
    return after.rank;
  }

  async #assertAssignee(projectId: string, assigneeId: string | null): Promise<void> {
    if (assigneeId === null) return;
    const member = isUuid(assigneeId)
      ? await this.#deps.memberships.get(projectId, assigneeId)
      : null;
    // Someone still joining (#94) takes work once the terms that name them are agreed.
    if (member === null || !inWorkspace(member.role)) {
      throw taskInvalid({
        path: 'assigneeId',
        code: 'not_a_member',
        message: 'Assign the task to a member of the project.',
      });
    }
  }

  async #assertDeliverable(projectId: string, key: string | null): Promise<void> {
    if (key === null) return;
    const agreement = await this.#deps.agreements.current(projectId);
    if (!agreement?.deliverables.some((deliverable) => deliverable.key === key)) {
      throw taskInvalid({
        path: 'deliverableKey',
        code: 'deliverable_unknown',
        message: 'Use the key of a deliverable in the current agreement.',
      });
    }
  }
}

export interface TaskUnassignerDeps extends Pick<
  TaskServiceDeps,
  'tasks' | 'events' | 'submissions' | 'clock'
> {
  readonly ops: Pick<OpsRepository, 'unassignItems'>;
}

/**
 * Unassigns a member's tasks (#19) and checklist items (#20) when their membership ends, in the
 * unit of work that ends it, and withdraws the work they have under review (#33): nothing stays
 * with someone who can no longer see it.
 */
export class TaskUnassigner {
  readonly #deps: TaskUnassignerDeps;

  constructor(deps: TaskUnassignerDeps) {
    this.#deps = deps;
  }

  async unassignLeaver(projectId: string, userId: string, actor: EventActor): Promise<void> {
    const { tasks, ops, events, submissions, clock } = this.#deps;
    await submissions.withdrawLeaver(projectId, userId, actor);
    const now = clock.now();
    for (const task of await tasks.unassign(projectId, userId, now)) {
      await events.record({
        type: 'task.updated',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { taskId: task.id, title: task.title, fields: ['assigneeId'], assigneeId: null },
      });
    }
    const itemTasks = new Map<string, Task>();
    for (const item of await ops.unassignItems(projectId, userId, now)) {
      // An item goes with its task, so the task is there.
      const task = itemTasks.get(item.taskId) ?? (await tasks.get(projectId, item.taskId))!;
      itemTasks.set(task.id, task);
      await events.record({
        type: 'checklist.item_changed',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: checklistPayload(task, item, ['assigneeId']),
      });
    }
  }
}
