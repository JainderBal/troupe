import { InvalidState, NotFound, Validation } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import type { ChecklistItem, OpsDetails } from '../domain/ops.js';
import type { Project } from '../domain/projects.js';
import { parseTaskRef, type Task, type TaskStatus } from '../domain/tasks.js';
import type { Deliverable } from '../domain/terms.js';
import { type Actor, reaches } from '../domain/users.js';
import type { Asset } from '../domain/assets.js';
import { MAX_MESSAGE_ATTACHMENTS } from '../domain/chat.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { AssetService, LinkInput } from './assets.js';
import type { Authz } from './authz.js';
import type { ChatService, MessageView } from './chat.js';
import type { OpsService } from './ops.js';
import type { TaskService } from './tasks.js';

/** The thread messages a brief brings: the latest ones, enough to catch up. */
export const BRIEF_MESSAGES = 20;
/** Output links one finished piece of work may carry: all ride on its one message. */
export const MAX_FINISH_LINKS = MAX_MESSAGE_ATTACHMENTS;

export interface AgentWorkServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly tasks: TaskRepository;
  readonly projects: ProjectRepository;
  readonly agreements: AgreementRepository;
  /** The board's own rules move tasks. */
  readonly board: TaskService;
  /** Chat's own rules post in task threads. */
  readonly chat: ChatService;
  /** The files and links service keeps output links. */
  readonly assets: AssetService;
  /** And ops tasks' details and checklists are read as members read them. */
  readonly ops: OpsService;
}

/** How a task is named: its reference, and its project when the reference alone is not enough. */
export interface TaskPointer {
  /** `T-12`. */
  readonly taskRef: string;
  /** Needed only when the person has a task with that number in more than one project. */
  readonly projectId?: string | null;
}

/** Everything an agent needs to work on a task, as its person may see it. */
export interface TaskBrief {
  readonly task: Task;
  readonly project: Pick<Project, 'id' | 'title' | 'story' | 'timezone' | 'status'>;
  /** The agreed deliverable it works towards, as the current agreement has it. */
  readonly deliverable: Deliverable | null;
  /** An ops task's details (null while nobody has set them) and checklist; null for other tasks. */
  readonly ops: {
    readonly details: OpsDetails | null;
    readonly checklist: readonly ChecklistItem[];
  } | null;
  /** The task's thread, with its latest messages, oldest first. */
  readonly thread: { readonly channelId: string; readonly messages: readonly MessageView[] };
}

/** An update posted on a task, and the task it is on. */
export interface PostedUpdate {
  readonly task: Task;
  readonly message: MessageView;
}

export interface FinishInput {
  /** What was done, posted in the task's thread. */
  readonly summary: string;
  /** Where the work is, kept as links on the task and carried by the message. */
  readonly links?: readonly LinkInput[];
}

export interface FinishedWork {
  readonly task: Task;
  readonly message: MessageView;
  readonly links: readonly Asset[];
  /**
   * The task needs review (#33–#35): it stays where it was, and is done once a submission of
   * the work passes review.
   */
  readonly needsReview: boolean;
}

/**
 * The work loop for a creator's own Claude Code (#28): find a task by its reference, read its
 * brief, start it, post updates, move it and finish it. Each step acts as the token's person
 * through the board's and chat's own services, so their rules, the policy and its agent allowlist
 * hold just as they do in the web app.
 */
export class AgentWorkService {
  readonly #deps: AgentWorkServiceDeps;

  constructor(deps: AgentWorkServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The task a reference names, among the projects the actor reaches: the named project, the
   * one a token is limited to, or else every project the person is in.
   *
   * @throws Validation `task_ref_invalid`, or `task_ref_ambiguous` when the number is in several
   *   of the person's projects and none is named (`details.projectIds` lists them)
   * @throws NotFound `task_not_found`, or `project_not_found` for a project out of reach
   */
  async resolve(actor: Actor, pointer: TaskPointer): Promise<Task> {
    const number = parseTaskRef(pointer.taskRef);
    if (number === null) throw taskRefInvalid();
    const { authz, tasks } = this.#deps;
    const projectId = pointer.projectId ?? actor.projectId ?? null;
    if (projectId !== null) {
      if (!isUuid(projectId)) throw projectNotFound();
      await authz.require(actor, projectId, 'project.read');
      const task = await tasks.getByNumber(projectId, number);
      if (task === null) throw taskNotFound(pointer.taskRef);
      return task;
    }
    const found = (await tasks.listByNumber(actor.userId, number)).filter((task) =>
      reaches(actor, task.projectId),
    );
    const [task] = found;
    if (task === undefined) throw taskNotFound(pointer.taskRef);
    if (found.length > 1) {
      throw taskRefAmbiguous(
        pointer.taskRef,
        found.map((each) => each.projectId),
      );
    }
    await authz.require(actor, task.projectId, 'project.read');
    return task;
  }

  /** The task, its project's story, its deliverable, its checklist and its thread's latest. */
  async brief(actor: Actor, pointer: TaskPointer): Promise<TaskBrief> {
    const task = await this.resolve(actor, pointer);
    const { projects, agreements, chat } = this.#deps;
    const project = await projects.get(task.projectId);
    if (project === null) throw projectNotFound();
    const agreement =
      task.deliverableKey === null ? null : await agreements.current(task.projectId);
    const deliverable =
      agreement?.deliverables.find(({ key }) => key === task.deliverableKey) ?? null;
    const ops =
      task.kind === 'ops' ? await this.#deps.ops.get(actor, task.projectId, task.id) : null;
    const channelId = await this.#threadOf(actor, task);
    const page = await chat.messages(actor, task.projectId, channelId, { limit: BRIEF_MESSAGES });
    return {
      task,
      project: {
        id: project.id,
        title: project.title,
        story: project.story,
        timezone: project.timezone,
        status: project.status,
      },
      deliverable,
      ops: ops === null ? null : { details: ops.details, checklist: ops.checklist },
      thread: { channelId, messages: [...page.items].reverse() },
    };
  }

  /**
   * Starts work: the task moves to the top of `in_progress`, by the board's rules. A task in
   * progress already stays as it is, and a done one is not reopened by starting it.
   *
   * @throws InvalidState `task_done`, or the board's `task_in_review`
   */
  async start(actor: Actor, pointer: TaskPointer): Promise<Task> {
    const task = await this.resolve(actor, pointer);
    if (task.status === 'in_progress') return task;
    if (task.status === 'done') throw taskDone(pointer.taskRef);
    return this.#deps.board.move(actor, task.projectId, task.id, {
      status: 'in_progress',
      afterId: null,
    });
  }

  /**
   * Moves the task to the top of a column, by the board's rules: `blocked` needs a reason, and a
   * task that needs review is done only through review. Where it is already, it stays.
   */
  async setStatus(
    actor: Actor,
    pointer: TaskPointer,
    status: TaskStatus,
    blockedReason: string | null = null,
  ): Promise<Task> {
    const task = await this.resolve(actor, pointer);
    const same =
      task.status === status && (status !== 'blocked' || task.blockedReason === blockedReason);
    if (same) return task;
    return this.#deps.board.move(actor, task.projectId, task.id, {
      status,
      afterId: null,
      blockedReason,
    });
  }

  /** Posts in the task's thread, as the person through their Claude Code. */
  async postUpdate(actor: Actor, pointer: TaskPointer, body: string): Promise<PostedUpdate> {
    const task = await this.resolve(actor, pointer);
    const channelId = await this.#threadOf(actor, task);
    const message = await this.#deps.chat.post(actor, task.projectId, channelId, { body });
    return { task, message };
  }

  /**
   * Finishes work, all at once or not at all: the links are kept on the task, the summary is
   * posted in its thread carrying them, and a task that needs no review moves to the top of
   * `done`. One that needs review, or is in review already, stays where it is.
   *
   * @throws Validation `too_many_links`
   */
  async finish(actor: Actor, pointer: TaskPointer, input: FinishInput): Promise<FinishedWork> {
    const links = input.links ?? [];
    if (links.length > MAX_FINISH_LINKS) throw tooManyLinks();
    const found = await this.resolve(actor, pointer);
    const { unitOfWork, assets, chat, board, tasks } = this.#deps;
    return unitOfWork.run(async () => {
      const kept: Asset[] = [];
      for (const link of links) {
        const asset = await assets.addLink(actor, found.projectId, link);
        await assets.attach(actor, found.projectId, found.id, asset.id);
        kept.push(asset);
      }
      const channelId = await this.#threadOf(actor, found);
      const message = await chat.post(actor, found.projectId, channelId, {
        body: input.summary,
        assetIds: kept.map(({ id }) => id),
      });
      const current = (await tasks.get(found.projectId, found.id)) ?? found;
      const stays =
        current.requiresReview || current.status === 'done' || current.status === 'in_review';
      const task = stays
        ? current
        : await board.move(actor, found.projectId, found.id, { status: 'done', afterId: null });
      return { task, message, links: kept, needsReview: current.requiresReview };
    });
  }

  async #threadOf(actor: Actor, task: Task): Promise<string> {
    const [thread] = await this.#deps.chat.channels(actor, task.projectId, { taskId: task.id });
    if (thread === undefined) throw new Error(`The thread of task ${task.id} could not be opened.`);
    return thread.channel.id;
  }
}

function taskRefInvalid(): Validation {
  return new Validation('task_ref_invalid', 'A task reference looks like T-12.', [
    { path: 'taskRef', message: 'Use T- and the task number, as in T-12.' },
  ]);
}

function taskRefAmbiguous(ref: string, projectIds: readonly string[]): Validation {
  return new Validation(
    'task_ref_ambiguous',
    `${ref} names a task in more than one of your projects. Say which with projectId.`,
    [{ path: 'projectId', message: 'One of the projects in details.projectIds.' }],
    { details: { projectIds } },
  );
}

function taskNotFound(ref: string): NotFound {
  return new NotFound('task_not_found', `There is no task ${ref.trim()} you can see.`);
}

function projectNotFound(): NotFound {
  return new NotFound('project_not_found', 'Project not found.');
}

function taskDone(ref: string): InvalidState {
  return new InvalidState(
    'task_done',
    `${ref.trim()} is done already. Move it back first if there is more to do on it.`,
  );
}

function tooManyLinks(): Validation {
  return new Validation(
    'too_many_links',
    `Finished work carries at most ${String(MAX_FINISH_LINKS)} links.`,
    [{ path: 'links', message: `At most ${String(MAX_FINISH_LINKS)}.` }],
  );
}
