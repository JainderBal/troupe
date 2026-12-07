import type { TimePosition } from '../../domain/pagination.js';
import type { TaskProposal } from '../../domain/task-proposals.js';
import {
  newestProposalsFirst,
  taskProposalNotFound,
  type TaskProposalQuery,
  type TaskProposalRepository,
} from '../task-proposals.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const TASK_PROPOSALS = 'task_proposals';

function olderThan(proposal: TaskProposal, position: TimePosition): boolean {
  const time = proposal.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && proposal.id < position.id);
}

export class MemoryTaskProposalRepository implements TaskProposalRepository {
  readonly #rows: MemoryTable<TaskProposal>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, TASK_PROPOSALS);
  }

  insert(proposal: TaskProposal): Promise<void> {
    this.#rows.insert(proposal);
    return Promise.resolve();
  }

  get(projectId: string, id: string): Promise<TaskProposal | null> {
    const proposal = this.#rows.get(id);
    return Promise.resolve(proposal?.projectId === projectId ? proposal : null);
  }

  update(proposal: TaskProposal): Promise<void> {
    if (this.#rows.get(proposal.id)?.projectId !== proposal.projectId) {
      return Promise.reject(taskProposalNotFound());
    }
    this.#rows.update(proposal);
    return Promise.resolve();
  }

  list(projectId: string, query: TaskProposalQuery): Promise<TaskProposal[]> {
    const { status, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (proposal) =>
            proposal.projectId === projectId &&
            (status === null || proposal.status === status) &&
            (before === null || olderThan(proposal, before)),
        )
        .sort(newestProposalsFirst)
        .slice(0, limit + 1),
    );
  }
  countPending(projectId: string): Promise<number> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((proposal) => proposal.projectId === projectId && proposal.status === 'pending')
        .length,
    );
  }
}
