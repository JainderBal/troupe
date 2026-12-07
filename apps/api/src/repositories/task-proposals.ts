import { NotFound } from '../domain/errors.js';
import type { TimePosition } from '../domain/pagination.js';
import type { TaskProposal, TaskProposalStatus } from '../domain/task-proposals.js';

export function taskProposalNotFound(): NotFound {
  return new NotFound('task_proposal_not_found', 'Task proposal not found.');
}

export interface TaskProposalQuery {
  /** Only proposals in this state; all of them when null. */
  readonly status: TaskProposalStatus | null;
  readonly before: TimePosition | null;
  readonly limit: number;
}

/**
 * Task proposals (#29), going with their project. A decision changes a proposal once, under the
 * project's row lock, so two people deciding at once never both win.
 */
export interface TaskProposalRepository {
  insert(proposal: TaskProposal): Promise<void>;
  get(projectId: string, id: string): Promise<TaskProposal | null>;
  /** @throws NotFound `task_proposal_not_found` */
  update(proposal: TaskProposal): Promise<void>;
  /**
   * The project's proposals, newest first (ties by id, highest first), in one state when asked,
   * from just before `before`, up to `limit + 1`.
   */
  list(projectId: string, query: TaskProposalQuery): Promise<TaskProposal[]>;
  /** How many of the project's proposals wait for a decision. */
  countPending(projectId: string): Promise<number>;
}

/** Newest first; ties by id, highest first, as Postgres orders them. */
export function newestProposalsFirst(a: TaskProposal, b: TaskProposal): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
