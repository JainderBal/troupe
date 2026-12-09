/**
 * Agent sessions (#30): what teammates see of each other's Claude Code at work. A session is one
 * person's Claude Code on one task, from `start_work` until `finish_work`, told from the tool calls
 * it makes: when it started, when it was last seen, how many calls it made and the tool it called
 * last. Never what a call sent or got back: that can hold people's words.
 */
export interface AgentSession {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string;
  /** Whose Claude Code it is. */
  readonly userId: string;
  readonly startedAt: Date;
  /** When its latest call was made. */
  readonly lastSeenAt: Date;
  /** When it finished: the time of its latest call. Null while it is open. */
  readonly finishedAt: Date | null;
  /** The calls counted towards it, its first and last included. */
  readonly toolCallCount: number;
  /** The tool its latest call was to, such as `post_update`. */
  readonly lastTool: string;
}

export const AGENT_SESSION_STATUSES = ['working', 'idle', 'finished'] as const;
export type AgentSessionStatus = (typeof AGENT_SESSION_STATUSES)[number];

/** An open session with no call for this long is idle, until its next call about its task. */
export const AGENT_IDLE_AFTER_MS = 30 * 60_000;

/** One tool call, as a session counts it: the tool, and when the call was made. */
export interface SeenCall {
  readonly tool: string;
  readonly at: Date;
}

/**
 * Where a session is at `now`: `finished` once it is, else `idle` after
 * {@link AGENT_IDLE_AFTER_MS} without a call, else `working`.
 */
export function sessionStatus(
  session: Pick<AgentSession, 'lastSeenAt' | 'finishedAt'>,
  now: Date,
): AgentSessionStatus {
  if (session.finishedAt !== null) return 'finished';
  return now.getTime() - session.lastSeenAt.getTime() >= AGENT_IDLE_AFTER_MS ? 'idle' : 'working';
}

/** A session that its first call opens. */
export function opened(
  owner: Pick<AgentSession, 'id' | 'projectId' | 'taskId' | 'userId'>,
  call: SeenCall,
): AgentSession {
  return {
    id: owner.id,
    projectId: owner.projectId,
    taskId: owner.taskId,
    userId: owner.userId,
    startedAt: call.at,
    lastSeenAt: call.at,
    finishedAt: null,
    toolCallCount: 1,
    lastTool: call.tool,
  };
}

/**
 * An open session with one more call counted. Calls overlap, so one can end after a later one: it
 * counts, but leaves when the session was last seen, and its last tool, as they are.
 */
export function touched(session: AgentSession, call: SeenCall): AgentSession {
  if (session.finishedAt !== null) throw new Error('A finished session counts no more calls.');
  const latest = call.at.getTime() >= session.lastSeenAt.getTime();
  return {
    ...session,
    lastSeenAt: latest ? call.at : session.lastSeenAt,
    toolCallCount: session.toolCallCount + 1,
    lastTool: latest ? call.tool : session.lastTool,
  };
}

/** A session finished at its latest call. */
export function finished(session: AgentSession): AgentSession {
  return { ...session, finishedAt: session.lastSeenAt };
}
