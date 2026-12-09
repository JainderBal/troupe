/**
 * The audit of what agents do (#27): one row for every call of a Troupe tool through MCP,
 * failures included. It keeps which tool, for which project, how the call ended and how long it
 * took; never its arguments or its result, which can hold people's words.
 */
export interface AgentToolCall {
  readonly id: string;
  /** The agent token the call came with; its calls go with it. */
  readonly tokenId: string;
  /** The person the token belongs to, who the agent acted as. */
  readonly userId: string;
  readonly tool: string;
  /** The project the call named, if it named one: it may not exist, or not be the caller's. */
  readonly projectId: string | null;
  readonly outcome: AgentCallOutcome;
  /** Why it failed: a domain error's code, `invalid_input` or `internal_error`. */
  readonly errorCode: string | null;
  readonly durationMs: number;
  readonly createdAt: Date;
}

export const AGENT_CALL_OUTCOMES = ['ok', 'error'] as const;
export type AgentCallOutcome = (typeof AGENT_CALL_OUTCOMES)[number];

/** Tool names: lowercase words joined by underscores, such as `list_projects`. */
export const TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** The code of a call whose arguments do not match the tool's input schema. */
export const INVALID_INPUT = 'invalid_input';
/** The code of a call that failed for a reason the agent cannot act on. */
export const INTERNAL_ERROR = 'internal_error';

/** Calls are deleted this long after they were made, by maintenance. */
export const AGENT_CALL_RETENTION_MS = 90 * 24 * 60 * 60_000;
