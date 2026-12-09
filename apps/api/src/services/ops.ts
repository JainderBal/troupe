import { isUuid } from '../domain/ids.js';
import {
  assertOpsTask,
  assertRoomForItem,
  changedItem,
  type ChecklistItem,
  type ChecklistItemField,
  type ChecklistItemFields,
  checklistItemInvalid,
  movedItem,
  type OpsDetails,
  type OpsInput,
  opsChanges,
  parseChecklistItemFields,
  parseOpsFields,
} from '../domain/ops.js';
import { rankBetween } from '../domain/ranks.js';
import { type Task, taskOwnership } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import { assertVersion, FIRST_VERSION, nextVersion } from '../domain/versioning.js';
import { inWorkspace } from '../domain/policies.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import { checklistItemNotFound, type OpsRepository } from '../repositories/ops.js';
import type { MembershipRepository } from '../repositories/projects.js';
import { type TaskRepository, taskNotFound } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertAllowed, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface OpsServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly tasks: TaskRepository;
  readonly ops: OpsRepository;
  readonly memberships: MembershipRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** An ops task's details and checklist, with the task as it is now. */
export interface TaskOps {
  /** The task: its version guards the details (`If-Match`). */
  readonly task: Task;
  /** Null while nobody has set them. */
  readonly details: OpsDetails | null;
  /** In order. */
  readonly checklist: readonly ChecklistItem[];
}

export interface NewChecklistItemInput {
  readonly text: string;
  /** A member; nobody when left out. */
  readonly assigneeId?: string | null;
}

export interface ChecklistMoveInput {
  /** The item it goes after; null puts it first. */
  readonly afterId: string | null;
}

/** What checklist events say about an item: never more than the task's members may see. */
export function checklistPayload(
  task: Pick<Task, 'id' | 'title'>,
  item: ChecklistItem,
  fields?: readonly ChecklistItemField[],
): Readonly<Record<string, unknown>> {
  return {
    taskId: task.id,
    title: task.title,
    itemId: item.id,
    text: item.text,
    assigneeId: item.assigneeId,
    done: item.done,
    ...(fields === undefined ? {} : { fields: [...fields] }),
  };
}

function itemIn(checklist: readonly ChecklistItem[], itemId: string): ChecklistItem {
  const item = checklist.find(({ id }) => id === itemId);
  if (item === undefined) throw checklistItemNotFound();
  return item;
}

/**
 * Ops tasks (#20): the details of errands such as booking a venue, and the checklists of their
 * steps. Everything here follows the task's own permissions: members read it, and whoever may
 * change the task changes its details and checklist. Changes run under the project's row lock,
 * like the board's, so checklist ranks never collide.
 */
export class OpsService {
  readonly #deps: OpsServiceDeps;

  constructor(deps: OpsServiceDeps) {
    this.#deps = deps;
  }

  /**
   * An ops task's details and checklist. Only members see them, so a vendor's contact never
   * leaves the project.
   *
   * @throws InvalidState `task_not_ops`
   */
  async get(actor: Actor, projectId: string, taskId: string): Promise<TaskOps> {
    const { authz, ops } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const task = await this.#task(projectId, taskId);
    assertOpsTask(task);
    return {
      task,
      details: await ops.getDetails(projectId, task.id),
      checklist: await ops.listItems(projectId, task.id),
    };
  }

  /**
   * Sets an ops task's details, against the version of the task the actor last loaded: they are
   * part of the task, so setting them makes a new version of it. Details as they already are
   * change nothing.
   *
   * @throws Validation `ops_invalid`
   * @throws InvalidState `task_not_ops`
   * @throws PreconditionFailed `stale_version`
   */
  async setDetails(
    actor: Actor,
    projectId: string,
    taskId: string,
    expectedVersion: number,
    input: OpsInput,
  ): Promise<TaskOps> {
    const fields = parseOpsFields(input);
    const { unitOfWork, authz, tasks, ops, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertOpsTask(task);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      assertVersion(task.version, expectedVersion, 'task');
      const current = await ops.getDetails(projectId, task.id);
      const checklist = await ops.listItems(projectId, task.id);
      const changes = opsChanges(current, fields);
      if (changes.length === 0) return { ops: { task, details: current, checklist }, changes };

      const now = clock.now();
      const details: OpsDetails = {
        taskId: task.id,
        projectId,
        ...fields,
        updatedBy: actor.userId,
        updatedAt: now,
      };
      const updated: Task = { ...task, updatedAt: now, version: nextVersion(task.version) };
      await ops.saveDetails(details);
      await tasks.update(updated);
      await events.record({
        type: 'task.ops_changed',
        projectId,
        actor,
        audience: { kind: 'members' },
        // Never the vendor's contact or the budget note: events travel further (#23, #25).
        payload: {
          taskId: task.id,
          title: task.title,
          category: details.category,
          fields: changes,
        },
      });
      return { ops: { task: updated, details, checklist }, changes };
    });
    if (result.changes.length > 0) {
      logger.info({ projectId, taskId, fields: result.changes }, 'ops details set');
    }
    return result.ops;
  }

  /**
   * Adds an item at the end of an ops task's checklist, not yet done. Whoever may change the task
   * may; the assignee must be a member.
   *
   * @throws Validation `checklist_item_invalid`
   * @throws InvalidState `task_not_ops` or `checklist_full`
   */
  async addItem(
    actor: Actor,
    projectId: string,
    taskId: string,
    input: NewChecklistItemInput,
  ): Promise<ChecklistItem> {
    const fields = parseChecklistItemFields({ text: input.text, assigneeId: input.assigneeId });
    const { unitOfWork, authz, ops, events, ids, clock, logger } = this.#deps;
    const item = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const { task, checklist } = await this.#checklist(projectId, taskId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      assertRoomForItem(checklist.length);
      const assigneeId = fields.assigneeId ?? null;
      await this.#assertAssignee(projectId, assigneeId);
      const now = clock.now();
      const added: ChecklistItem = {
        id: ids.next(),
        projectId,
        taskId: task.id,
        text: fields.text!,
        done: false,
        doneBy: null,
        doneAt: null,
        assigneeId,
        rank: rankBetween(checklist.at(-1)?.rank ?? null, null),
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        version: FIRST_VERSION,
      };
      await ops.insertItem(added);
      await events.record({
        type: 'checklist.item_added',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: checklistPayload(task, added),
      });
      return added;
    });
    logger.info({ projectId, taskId, itemId: item.id }, 'checklist item added');
    return item;
  }

  /**
   * Changes a checklist item against the version the actor last loaded: its text, its assignee,
   * or whether it is done. Whoever may change the task may change its items; whoever an item is
   * assigned to may also check it off, and back.
   *
   * @throws NotFound `checklist_item_not_found`
   * @throws Validation `checklist_item_invalid`
   * @throws InvalidState `task_not_ops`
   * @throws PreconditionFailed `stale_version`
   */
  async changeItem(
    actor: Actor,
    projectId: string,
    taskId: string,
    itemId: string,
    expectedVersion: number,
    input: ChecklistItemFields,
  ): Promise<ChecklistItem> {
    const fields = parseChecklistItemFields(input);
    const { unitOfWork, authz, ops, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const { task, checklist } = await this.#checklist(projectId, taskId);
      const item = itemIn(checklist, itemId);
      const onlyDone = fields.text === undefined && fields.assigneeId === undefined;
      assertAllowed(
        actor,
        access,
        'task.update',
        taskOwnership(task, onlyDone ? item.assigneeId : null),
      );
      assertVersion(item.version, expectedVersion, 'checklist item');
      const change = changedItem(item, fields, actor.userId, clock.now());
      if (change.fields.length === 0) return change;
      if (change.fields.includes('assigneeId')) {
        await this.#assertAssignee(projectId, change.item.assigneeId);
      }
      await ops.updateItem(change.item);
      const done = change.item.done ? 'checklist.item_checked' : 'checklist.item_unchecked';
      await events.record({
        type: change.fields.includes('done') ? done : 'checklist.item_changed',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: checklistPayload(task, change.item, change.fields),
      });
      return change;
    });
    if (result.fields.length > 0) {
      logger.info({ projectId, taskId, itemId, fields: result.fields }, 'checklist item changed');
    }
    return result.item;
  }

  /**
   * Puts a checklist item after another item of the same checklist, or first. An item already in
   * that place is left as it is. `checklist.item_moved` stays out of the activity feed.
   *
   * @throws NotFound `checklist_item_not_found`
   * @throws Validation `checklist_item_invalid` (`position_invalid`)
   * @throws InvalidState `task_not_ops`
   */
  async moveItem(
    actor: Actor,
    projectId: string,
    taskId: string,
    itemId: string,
    input: ChecklistMoveInput,
  ): Promise<ChecklistItem> {
    const { unitOfWork, authz, ops, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const { task, checklist } = await this.#checklist(projectId, taskId);
      const item = itemIn(checklist, itemId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      const others = checklist.filter(({ id }) => id !== item.id);
      const index =
        input.afterId === null ? -1 : others.findIndex(({ id }) => id === input.afterId);
      if (input.afterId !== null && index === -1) {
        throw checklistItemInvalid(
          'afterId',
          'position_invalid',
          'Put the item after another item of the same checklist.',
        );
      }
      const before = index === -1 ? null : others[index]!.rank;
      const next = others[index + 1]?.rank ?? null;
      const inPlace =
        (before === null || item.rank > before) && (next === null || item.rank < next);
      if (inPlace) return { item, moved: false };

      const updated = movedItem(item, rankBetween(before, next), clock.now());
      await ops.updateItem(updated);
      await events.record({
        type: 'checklist.item_moved',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { taskId: task.id, itemId: item.id },
      });
      return { item: updated, moved: true };
    });
    if (result.moved) logger.info({ projectId, taskId, itemId }, 'checklist item moved');
    return result.item;
  }

  /**
   * Deletes a checklist item. Whoever may change the task may.
   *
   * @throws NotFound `checklist_item_not_found`
   * @throws InvalidState `task_not_ops`
   */
  async deleteItem(actor: Actor, projectId: string, taskId: string, itemId: string): Promise<void> {
    const { unitOfWork, authz, ops, events, logger } = this.#deps;
    await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const { task, checklist } = await this.#checklist(projectId, taskId);
      const item = itemIn(checklist, itemId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      await ops.deleteItem(projectId, task.id, item.id);
      await events.record({
        type: 'checklist.item_deleted',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: checklistPayload(task, item),
      });
    });
    logger.info({ projectId, taskId, itemId }, 'checklist item deleted');
  }

  async #task(projectId: string, taskId: string): Promise<Task> {
    const task = isUuid(taskId) ? await this.#deps.tasks.get(projectId, taskId) : null;
    if (task === null) throw taskNotFound();
    return task;
  }

  /** An ops task, and its checklist in order. */
  async #checklist(projectId: string, taskId: string) {
    const task = await this.#task(projectId, taskId);
    assertOpsTask(task);
    return { task, checklist: await this.#deps.ops.listItems(projectId, task.id) };
  }

  async #assertAssignee(projectId: string, assigneeId: string | null): Promise<void> {
    if (assigneeId === null) return;
    const member = isUuid(assigneeId)
      ? await this.#deps.memberships.get(projectId, assigneeId)
      : null;
    // Someone still joining (#94) takes work once the terms that name them are agreed.
    if (member === null || !inWorkspace(member.role)) {
      throw checklistItemInvalid(
        'assigneeId',
        'not_a_member',
        'Assign the item to a member of the project.',
      );
    }
  }
}
