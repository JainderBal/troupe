import { INTERNAL_ERROR, type AgentToolCall } from '../domain/agent-calls.js';
import { isDomainError } from '../domain/errors.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AgentToolCallRepository } from '../repositories/agent-tool-calls.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';

export interface AgentCallServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly agentToolCalls: AgentToolCallRepository;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** Who makes a tool call: the token's person, acting through their Claude Code, and the token. */
export interface AgentCaller {
  readonly actor: Actor;
  readonly tokenId: string;
}

/** What a call is: the tool, and the project it is in, if any. */
export interface ToolCallRef<T = unknown> {
  readonly tool: string;
  /** The project the call named, or the one its token is limited to. */
  readonly projectId: string | null;
  /** The project a call that worked acted in, as its result shows: kept instead, when known. */
  readonly projectOf?: (result: T) => string | null;
}

/**
 * The audit of agents' tool calls (#27): every call through MCP is recorded with how it ended and
 * how long it took, failures included, so a person can see what their Claude Code did.
 */
export class AgentCallService {
  readonly #deps: AgentCallServiceDeps;

  constructor(deps: AgentCallServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Runs a tool call and records it. What `run` returns or throws passes through unchanged: a
   * failure to record is logged, and never changes the call's outcome. A failure that is not a
   * domain error is logged too, as it is not the agent's to fix.
   */
  async track<T>(caller: AgentCaller, call: ToolCallRef<T>, run: () => Promise<T>): Promise<T> {
    const started = this.#deps.clock.now();
    let result: T;
    try {
      result = await run();
    } catch (error) {
      if (!isDomainError(error)) {
        this.#deps.logger.error(
          {
            tool: call.tool,
            tokenId: caller.tokenId,
            err:
              error instanceof Error
                ? { name: error.name, message: error.message, stack: error.stack }
                : String(error),
          },
          'agent tool failed',
        );
      }
      const errorCode = isDomainError(error) ? error.code : INTERNAL_ERROR;
      await this.#record(caller, call.tool, call.projectId, started, errorCode);
      throw error;
    }
    const projectId = call.projectOf?.(result) ?? call.projectId;
    await this.#record(caller, call.tool, projectId, started, null);
    return result;
  }

  async #record(
    caller: AgentCaller,
    tool: string,
    projectId: string | null,
    started: Date,
    errorCode: string | null,
  ): Promise<void> {
    const { unitOfWork, agentToolCalls, ids, clock, logger } = this.#deps;
    const row: AgentToolCall = {
      id: ids.next(),
      tokenId: caller.tokenId,
      userId: caller.actor.userId,
      tool,
      projectId,
      outcome: errorCode === null ? 'ok' : 'error',
      errorCode,
      durationMs: Math.max(0, clock.now().getTime() - started.getTime()),
      createdAt: started,
    };
    try {
      await unitOfWork.run(() => agentToolCalls.insert(row));
    } catch (error) {
      logger.error(
        {
          tool,
          tokenId: caller.tokenId,
          err: error instanceof Error ? error.message : String(error),
        },
        'agent tool call could not be recorded',
      );
    }
  }
}
