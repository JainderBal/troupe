import type { AgentSession } from '../../domain/agent-sessions.js';
import type { Cost } from '../../domain/costs.js';
import type { Membership, Project } from '../../domain/projects.js';
import type { Note } from '../../domain/notes.js';
import { titleKey, type TaskProposal } from '../../domain/task-proposals.js';
import { TASK_STATUSES, type Task, type TaskStatus, UNASSIGNED } from '../../domain/tasks.js';
import { nextVersion } from '../../domain/versioning.js';
import {
  type AssignedQuery,
  type AssignedTask,
  type BoardQuery,
  byBoardOrder,
  NO_DUE_DATE,
  type TaskRepository,
  taskNotFound,
} from '../tasks.js';
import { AGENT_SESSIONS } from './agent-sessions.js';
import { MemoryAssetTables } from './assets.js';
import { NOTES } from './notes.js';
import type { MemoryStore } from './store.js';
import { AGENT_REVIEW_REQUESTS, AGENT_REVIEWS } from './agent-reviews.js';
import {
  SUBMISSION_ESCALATIONS,
  SUBMISSION_REVIEWS,
  SUBMISSION_REVISIONS,
  SUBMISSIONS,
} from './submissions.js';
import { MemoryTable } from './table.js';
import { COSTS } from './costs.js';
import { TASK_PROPOSALS } from './task-proposals.js';

/** The memory table of each project's last task number (#28), keyed by project id. */
export const TASK_COUNTERS = 'task_counters';

export interface TaskCounter {
  /** The project's id. */
  readonly id: string;
  readonly lastNumber: number;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dueKey(task: Task): string {
  return task.dueDate ?? NO_DUE_DATE;
}

export class MemoryTaskRepository implements TaskRepository {
  readonly #rows: MemoryTable<Task>;
  readonly #counters: MemoryTable<TaskCounter>;
  readonly #projects: MemoryTable<Project>;
  readonly #memberships: MemoryTable<Membership>;
  /** What goes with a task (#20): its ops details, keyed by its id, and its checklist. */
  readonly #opsDetails: MemoryTable<{ readonly id: string }>;
  readonly #checklistItems: MemoryTable<{ readonly id: string; readonly taskId: string }>;
  /** And its chat thread (#21), with the thread's messages and read markers (#22). */
  readonly #channels: MemoryTable<{ readonly id: string; readonly taskId: string | null }>;
  readonly #messages: MemoryTable<{ readonly id: string; readonly channelId: string }>;
  readonly #reads: MemoryTable<{ readonly id: string; readonly marker: { channelId: string } }>;
  /** And what is attached to it (#24). */
  readonly #assets: MemoryAssetTables;
  /** Its notes go with it; a proposal it was made from lets go of it (#29). */
  readonly #notes: MemoryTable<Note>;
  readonly #proposals: MemoryTable<TaskProposal>;
  readonly #costs: MemoryTable<Cost>;
  readonly #sessions: MemoryTable<AgentSession>;
  readonly #submissions: MemoryTable<{ readonly id: string; readonly taskId: string }>;
  /** What goes with a submission: its revisions, reviews (#34), escalations and checks (#35). */
  readonly #ofSubmissions: readonly MemoryTable<{
    readonly id: string;
    readonly submissionId: string;
  }>[];

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'tasks');
    this.#counters = new MemoryTable(store, TASK_COUNTERS);
    this.#projects = new MemoryTable(store, 'projects');
    this.#memberships = new MemoryTable(store, 'project_members');
    this.#opsDetails = new MemoryTable(store, 'ops_details');
    this.#checklistItems = new MemoryTable(store, 'checklist_items');
    this.#channels = new MemoryTable(store, 'channels');
    this.#messages = new MemoryTable(store, 'messages');
    this.#reads = new MemoryTable(store, 'channel_reads');
    this.#assets = new MemoryAssetTables(store);
    this.#notes = new MemoryTable(store, NOTES);
    this.#proposals = new MemoryTable(store, TASK_PROPOSALS);
    this.#costs = new MemoryTable(store, COSTS);
    this.#sessions = new MemoryTable(store, AGENT_SESSIONS);
    this.#submissions = new MemoryTable(store, SUBMISSIONS);
    this.#ofSubmissions = [
      SUBMISSION_REVISIONS,
      SUBMISSION_REVIEWS,
      SUBMISSION_ESCALATIONS,
      AGENT_REVIEW_REQUESTS,
      AGENT_REVIEWS,
    ].map((name) => new MemoryTable(store, name));
  }

  nextNumber(projectId: string): Promise<number> {
    const counter = this.#counters.get(projectId);
    const next: TaskCounter = { id: projectId, lastNumber: (counter?.lastNumber ?? 0) + 1 };
    if (counter === null) this.#counters.insert(next);
    else this.#counters.update(next);
    return Promise.resolve(next.lastNumber);
  }

  insert(task: Task): Promise<void> {
    const taken = this.#project(task.projectId).some((other) => other.number === task.number);
    if (taken) {
      return Promise.reject(
        new Error(`Task number ${String(task.number)} is taken in its project.`),
      );
    }
    this.#rows.insert(task);
    return Promise.resolve();
  }

  get(projectId: string, id: string): Promise<Task | null> {
    const task = this.#rows.get(id);
    return Promise.resolve(task?.projectId === projectId ? task : null);
  }

  getMany(projectId: string, ids: readonly string[]): Promise<Task[]> {
    return Promise.resolve(
      [...new Set(ids)].flatMap((id) => {
        const task = this.#rows.get(id);
        return task?.projectId === projectId ? [task] : [];
      }),
    );
  }

  getByNumber(projectId: string, number: number): Promise<Task | null> {
    return Promise.resolve(this.#project(projectId).find((task) => task.number === number) ?? null);
  }

  listByNumber(userId: string, number: number): Promise<Task[]> {
    const projectIds = new Set(
      this.#memberships
        .all()
        .filter((membership) => membership.userId === userId && membership.leftAt === null)
        .map((membership) => membership.projectId),
    );
    return Promise.resolve(
      this.#rows
        .all()
        .filter((task) => task.number === number && projectIds.has(task.projectId))
        .sort((a, b) => compare(a.projectId, b.projectId)),
    );
  }

  update(task: Task): Promise<void> {
    const stored = this.#rows.get(task.id);
    if (stored?.projectId !== task.projectId) return Promise.reject(taskNotFound());
    this.#rows.update(task);
    return Promise.resolve();
  }

  delete(projectId: string, id: string): Promise<void> {
    if (this.#rows.get(id)?.projectId !== projectId) return Promise.reject(taskNotFound());
    // What Postgres cascades: the task's ops details, checklist, chat thread, attachments, agent
    // sessions and submissions, with their revisions, go with it.
    this.#opsDetails.delete(id);
    this.#assets.removeTask(id);
    for (const item of this.#checklistItems.all()) {
      if (item.taskId === id) this.#checklistItems.delete(item.id);
    }
    for (const channel of this.#channels.all()) {
      if (channel.taskId !== id) continue;
      for (const message of this.#messages.all()) {
        if (message.channelId === channel.id) this.#messages.delete(message.id);
      }
      for (const read of this.#reads.all()) {
        if (read.marker.channelId === channel.id) this.#reads.delete(read.id);
      }
      this.#channels.delete(channel.id);
    }
    for (const note of this.#notes.all()) {
      if (note.taskId === id) this.#notes.delete(note.id);
    }
    for (const proposal of this.#proposals.all()) {
      if (proposal.taskId === id) this.#proposals.update({ ...proposal, taskId: null });
    }
    // A shared cost (#42) outlives the task it paid for.
    for (const cost of this.#costs.all()) {
      if (cost.taskId === id) this.#costs.update({ ...cost, taskId: null });
    }
    for (const session of this.#sessions.all()) {
      if (session.taskId === id) this.#sessions.delete(session.id);
    }
    for (const submission of this.#submissions.all()) {
      if (submission.taskId !== id) continue;
      for (const table of this.#ofSubmissions) {
        for (const row of table.all()) {
          if (row.submissionId === submission.id) table.delete(row.id);
        }
      }
      this.#submissions.delete(submission.id);
    }
    this.#rows.delete(id);
    return Promise.resolve();
  }

  list(projectId: string, query: BoardQuery): Promise<Task[]> {
    const { status, assignee, kind, label, dueBefore, after, limit } = query;
    return Promise.resolve(
      this.#project(projectId)
        .filter(
          (task) =>
            (status === null || task.status === status) &&
            (assignee === null ||
              task.assigneeId === (assignee === UNASSIGNED ? null : assignee)) &&
            (kind === null || task.kind === kind) &&
            (label === null || task.labels.includes(label)) &&
            (dueBefore === null || (task.dueDate !== null && task.dueDate < dueBefore)) &&
            (after === null ||
              compare(task.rank, after.rank) > 0 ||
              (task.rank === after.rank && task.id > after.id)),
        )
        .sort(byBoardOrder)
        .slice(0, limit + 1),
    );
  }

  lastRank(projectId: string, status: TaskStatus): Promise<string | null> {
    const column = this.#column(projectId, status);
    return Promise.resolve(column.at(-1)?.rank ?? null);
  }

  nextRank(
    projectId: string,
    status: TaskStatus,
    after: string | null,
    excludeId: string,
  ): Promise<string | null> {
    const next = this.#column(projectId, status).find(
      (task) => task.id !== excludeId && (after === null || task.rank > after),
    );
    return Promise.resolve(next?.rank ?? null);
  }

  assignedTo(userId: string): Promise<Task[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((task) => task.assigneeId === userId)
        .sort((a, b) => compare(a.projectId, b.projectId) || a.number - b.number),
    );
  }

  listAssigned(userId: string, query: AssignedQuery): Promise<AssignedTask[]> {
    const { projectId, statuses, after, limit } = query;
    // The projects whose tasks count: the person is a current member, and the work goes on.
    const projects = new Map(
      this.#memberships
        .all()
        .filter((membership) => membership.userId === userId && membership.leftAt === null)
        .flatMap((membership) => {
          const project = this.#projects.get(membership.projectId);
          return project === null || project.status === 'done' ? [] : [[project.id, project]];
        }),
    );
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (task) =>
            task.assigneeId === userId &&
            projects.has(task.projectId) &&
            (projectId === null || task.projectId === projectId) &&
            statuses.includes(task.status) &&
            (after === null ||
              compare(dueKey(task), after.dueDate) > 0 ||
              (dueKey(task) === after.dueDate && task.id > after.id)),
        )
        .sort((a, b) => compare(dueKey(a), dueKey(b)) || compare(a.id, b.id))
        .slice(0, limit + 1)
        .map((task) => ({ task, projectTitle: projects.get(task.projectId)!.title })),
    );
  }

  listLinked(projectId: string, deliverableKeys: readonly string[]): Promise<Task[]> {
    return Promise.resolve(
      this.#project(projectId)
        .filter(
          (task) => task.deliverableKey !== null && deliverableKeys.includes(task.deliverableKey),
        )
        .sort(byBoardOrder),
    );
  }

  findOpenByTitles(projectId: string, titles: readonly string[]): Promise<Task[]> {
    const keys = new Set(titles.map(titleKey));
    return Promise.resolve(
      this.#project(projectId)
        .filter((task) => task.status !== 'done' && keys.has(titleKey(task.title)))
        .sort(byBoardOrder),
    );
  }

  countByStatus(projectId: string): Promise<Record<TaskStatus, number>> {
    const counts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0])) as Record<
      TaskStatus,
      number
    >;
    for (const task of this.#project(projectId)) counts[task.status] += 1;
    return Promise.resolve(counts);
  }

  listDue(projectId: string, limit: number): Promise<Task[]> {
    return Promise.resolve(
      this.#project(projectId)
        .filter((task) => task.status !== 'done' && task.dueDate !== null)
        .sort((a, b) => compare(a.dueDate ?? '', b.dueDate ?? '') || a.number - b.number)
        .slice(0, limit),
    );
  }

  listOpenAndDoneAfter(projectId: string, doneAfter: Date): Promise<Task[]> {
    return Promise.resolve(
      this.#project(projectId)
        .filter(
          (task) => task.status !== 'done' || (task.doneAt !== null && task.doneAt > doneAfter),
        )
        .sort((a, b) => a.number - b.number),
    );
  }

  unassign(projectId: string, userId: string, at: Date): Promise<Task[]> {
    const unassigned = this.#project(projectId)
      .filter((task) => task.assigneeId === userId)
      .map((task) => ({
        ...task,
        assigneeId: null,
        updatedAt: at,
        version: nextVersion(task.version),
      }));
    for (const task of unassigned) this.#rows.update(task);
    return Promise.resolve(unassigned.sort(byBoardOrder));
  }

  #project(projectId: string): Task[] {
    return this.#rows.all().filter((task) => task.projectId === projectId);
  }

  #column(projectId: string, status: TaskStatus): Task[] {
    return this.#project(projectId)
      .filter((task) => task.status === status)
      .sort(byBoardOrder);
  }
}
