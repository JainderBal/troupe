import type { AgentSession } from '../../domain/agent-sessions.js';
import type { TimePosition } from '../../domain/pagination.js';
import {
  type AgentSessionQuery,
  type AgentSessionRepository,
  lastSeenFirst,
  type OpenSessionQuery,
} from '../agent-sessions.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

/** The table's name, for the tasks and projects whose deletion takes their sessions with them. */
export const AGENT_SESSIONS = 'agent_sessions';

function seenBefore(session: AgentSession, position: TimePosition): boolean {
  const time = session.lastSeenAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && session.id < position.id);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class MemoryAgentSessionRepository implements AgentSessionRepository {
  readonly #rows: MemoryTable<AgentSession>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, AGENT_SESSIONS);
    this.#uow = uow;
  }

  insert(session: AgentSession): Promise<boolean> {
    const taken =
      session.finishedAt === null &&
      this.#rows
        .all()
        .some(
          (other) =>
            other.finishedAt === null &&
            other.userId === session.userId &&
            other.taskId === session.taskId,
        );
    if (taken) return Promise.resolve(false);
    this.#rows.insert(session);
    return Promise.resolve(true);
  }

  findOpenForUpdate(query: OpenSessionQuery): Promise<AgentSession[]> {
    // Units run one at a time, so holding the unit is holding the locks.
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('findOpenForUpdate'));
    }
    const { userId, taskId, projectId, seenAfter } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (session) =>
            session.finishedAt === null &&
            session.userId === userId &&
            (taskId === undefined || session.taskId === taskId) &&
            (projectId === undefined || session.projectId === projectId) &&
            (seenAfter === undefined || session.lastSeenAt.getTime() > seenAfter.getTime()),
        )
        .sort((a, b) => compare(a.id, b.id)),
    );
  }

  update(session: AgentSession): Promise<void> {
    if (!this.#rows.update(session)) {
      return Promise.reject(new Error(`Agent session ${session.id} is not stored.`));
    }
    return Promise.resolve();
  }

  list(projectId: string, query: AgentSessionQuery): Promise<AgentSession[]> {
    const { before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (session) =>
            session.projectId === projectId && (before === null || seenBefore(session, before)),
        )
        .sort(lastSeenFirst)
        .slice(0, limit + 1),
    );
  }
}
