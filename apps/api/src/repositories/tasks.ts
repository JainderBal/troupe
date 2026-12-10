import { NotFound } from '../domain/errors.js';
import type { Task, TaskKind, TaskStatus } from '../domain/tasks.js';

/** Where undated tasks sort among dated ones: after every real date. */
export const NO_DUE_DATE = '9999-12-31';

/** A page of the board resumes after the task with this rank and id. */
export interface BoardPosition {
  readonly rank: string;
  readonly id: string;
}

/** A page of someone's tasks resumes after the task with this due date and id. */
export interface DuePosition {
  /** The due date, or `NO_DUE_DATE` for a task without one. */
  readonly dueDate: string;
  readonly id: string;
}

export interface BoardQuery {
  readonly status: TaskStatus | null;
  /** A person's id, `none` for unassigned tasks, or null for any. */
  readonly assignee: string | null;
  readonly kind: TaskKind | null;
  readonly label: string | null;
  /** Only tasks due before this date (`YYYY-MM-DD`); undated tasks never are. */
  readonly dueBefore: string | null;
  readonly after: BoardPosition | null;
  readonly limit: number;
}

export interface AssignedQuery {
  /** One project, or null for every project the person is a member of. */
  readonly projectId: string | null;
  readonly statuses: readonly TaskStatus[];
  readonly after: DuePosition | null;
  readonly limit: number;
}

/** A task assigned to someone, with the title of its project. */
export interface AssignedTask {
  readonly task: Task;
  readonly projectTitle: string;
}

export function taskNotFound(): NotFound {
  return new NotFound('task_not_found', 'Task not found.');
}

/** Board order: by rank, then by id, each compared byte by byte (Postgres's `COLLATE "C"`). */
export function byBoardOrder(a: Pick<Task, 'rank' | 'id'>, b: Pick<Task, 'rank' | 'id'>): number {
  if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Each project's board (#19). Ranks order a column; ties never happen under the project lock. */
export interface TaskRepository {
  /**
   * Takes the project's next task number (#28): 1 for its first task, and never a number given
   * before, even to a task since deleted. Call it in the unit that inserts the task.
   */
  nextNumber(projectId: string): Promise<number>;
  insert(task: Task): Promise<void>;
  get(projectId: string, id: string): Promise<Task | null>;
  /** The project's tasks among these ids (#30), in no particular order: missing ones left out. */
  getMany(projectId: string, ids: readonly string[]): Promise<Task[]>;
  /** The project's task with this number (#28), or null. */
  getByNumber(projectId: string, number: number): Promise<Task | null>;
  /**
   * The tasks with this number in the projects `userId` is a current member of (#28), by project
   * id: what a reference can mean when no project is named.
   */
  listByNumber(userId: string, number: number): Promise<Task[]>;
  /** @throws NotFound `task_not_found` */
  update(task: Task): Promise<void>;
  /** @throws NotFound `task_not_found` */
  delete(projectId: string, id: string): Promise<void>;
  /** A project's tasks in board order (rank, then id), up to `limit + 1`. */
  list(projectId: string, query: BoardQuery): Promise<Task[]>;
  /** The highest rank in a column, or null when it is empty. */
  lastRank(projectId: string, status: TaskStatus): Promise<string | null>;
  /**
   * The lowest rank in a column above `after` (null: the lowest of all), leaving out the task
   * `excludeId` (the one being moved), or null when there is none.
   */
  nextRank(
    projectId: string,
    status: TaskStatus,
    after: string | null,
    excludeId: string,
  ): Promise<string | null>;
  /**
   * The tasks assigned to `userId` in projects they are a current member of and that are not
   * done (a done project's work is over), soonest due first (undated last, then by id), up to
   * `limit + 1`.
   */
  listAssigned(userId: string, query: AssignedQuery): Promise<AssignedTask[]>;
  /**
   * Every task assigned to `userId`, in any project and whatever its status or the project's: what
   * their export holds (#58). By project, then number.
   */
  assignedTo(userId: string): Promise<Task[]>;
  /** A project's tasks linked to these deliverables, in board order. */
  listLinked(projectId: string, deliverableKeys: readonly string[]): Promise<Task[]>;
  /**
   * The project's open tasks (not done) titled as any of `titles`, regardless of case (#29):
   * what a proposal may repeat. In board order.
   */
  findOpenByTitles(projectId: string, titles: readonly string[]): Promise<Task[]>;
  /** How many of the project's tasks each column holds (#29), every column listed. */
  countByStatus(projectId: string): Promise<Record<TaskStatus, number>>;
  /** The project's open tasks with a due date, soonest first (ties by number), up to `limit`. */
  listDue(projectId: string, limit: number): Promise<Task[]>;
  /**
   * The project's open tasks, and those done after `doneAfter`, by number: what a brief (#31) is
   * written from.
   */
  listOpenAndDoneAfter(projectId: string, doneAfter: Date): Promise<Task[]>;
  /**
   * Unassigns every task of `userId` in the project, as one change each (a new version), and
   * returns them as they are now.
   */
  unassign(projectId: string, userId: string, at: Date): Promise<Task[]>;
}
