import type { AgentSession } from '../domain/agent-sessions.js';
import type { TimePosition } from '../domain/pagination.js';

/** Which of a person's open sessions a call may count towards. */
export interface OpenSessionQuery {
  readonly userId: string;
  /** Only the one on this task. */
  readonly taskId?: string;
  /** Only those in this project. */
  readonly projectId?: string;
  /** Only those seen after this time: working ones, for the time a session takes to go idle. */
  readonly seenAfter?: Date;
}

export interface AgentSessionQuery {
  /** Where the page starts: just after this session's last-seen time (`createdAt`) and id. */
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Agent sessions (#30): one person's Claude Code on one task, going with the task. */
export interface AgentSessionRepository {
  /**
   * Adds a session. Returns false, adding nothing, when it is open and its person has one open
   * on the task already: a person has at most one open session on a task.
   */
  insert(session: AgentSession): Promise<boolean>;
  /** The person's open sessions that match, by id, each locked until the unit of work ends. */
  findOpenForUpdate(query: OpenSessionQuery): Promise<AgentSession[]>;
  /** Saves a session's calls, when it was last seen and when it finished. */
  update(session: AgentSession): Promise<void>;
  /**
   * A project's sessions, last seen first (ties by id, highest first), from just after `before`,
   * up to `limit + 1`.
   */
  list(projectId: string, query: AgentSessionQuery): Promise<AgentSession[]>;
}

/** Last seen first; ties by id, highest first, as Postgres orders them. */
export function lastSeenFirst(a: AgentSession, b: AgentSession): number {
  return (
    b.lastSeenAt.getTime() - a.lastSeenAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}
