import { INTERNAL_ERROR, type AgentToolCall } from '../domain/agent-calls.js';
import { isDomainError } from '../domain/errors.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import { NO_ERROR_REPORTER, type ErrorReporter } from '../ports/error-reporter.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import { NO_TELEMETRY, type Telemetry } from '../ports/telemetry.js';
import type { AgentToolCallRepository } from '../repositories/agent-tool-calls.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { AgentActivityService, AgentCallSeen, SessionEffect } from './agent-activity.js';

export interface AgentCallServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly agentToolCalls: AgentToolCallRepository;
  /** Where each call goes next, for the sessions members see (#30). */
  readonly activity: Pick<AgentActivityService, 'seen'>;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Traces each call and counts it by tool and outcome (#59); none by default. */
  readonly telemetry?: Telemetry;
  /** Where a call that failed unexpectedly is reported (#59); nowhere by default. */
  readonly errors?: ErrorReporter;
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
  /** The task a call that worked was about, as its result shows (#30). */
  readonly taskOf?: (result: T) => string | null;
  /** What a call that worked does to its person's session on that task (#30). */
  readonly session?: SessionEffect;
}

/**
 * The audit of agents' tool calls (#27): every call through MCP is recorded with how it ended and
 * how long it took, failures included, so a person can see what their Claude Code did. Each call
 * then counts towards its person's agent sessions (#30), which every member of the project sees.
 */
export class AgentCallService {
  readonly #deps: AgentCallServiceDeps;

  constructor(deps: AgentCallServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Runs a tool call, records it and counts it towards its person's sessions. What `run` returns
   * or throws passes through unchanged: a failure to record or count is logged, and never changes
   * the call's outcome. A failure that is not a domain error is logged and reported too, as it is
   * not the agent's to fix. Each call is a span, counted by tool and outcome (#59).
   */
  async track<T>(caller: AgentCaller, call: ToolCallRef<T>, run: () => Promise<T>): Promise<T> {
    const telemetry = this.#deps.telemetry ?? NO_TELEMETRY;
    let outcome: 'ok' | 'refused' | 'failed' = 'ok';
    try {
      return await telemetry.span(
        `mcp.tool ${call.tool}`,
        { attributes: { 'troupe.mcp.tool': call.tool } },
        () => this.#track(caller, call, run),
      );
    } catch (error) {
      outcome = isDomainError(error) ? 'refused' : 'failed';
      throw error;
    } finally {
      telemetry.count('troupe.mcp.tool.calls', 1, { tool: call.tool, outcome });
    }
  }

  async #track<T>(caller: AgentCaller, call: ToolCallRef<T>, run: () => Promise<T>): Promise<T> {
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
        (this.#deps.errors ?? NO_ERROR_REPORTER).report(error, { source: 'mcp', where: call.tool });
      }
      const errorCode = isDomainError(error) ? error.code : INTERNAL_ERROR;
      await this.#record(caller, call.tool, call.projectId, started, errorCode);
      // A call that failed was about no task: it keeps working sessions working.
      await this.#seen(caller, {
        userId: caller.actor.userId,
        tool: call.tool,
        at: started,
        projectId: call.projectId,
        taskId: null,
        effect: null,
      });
      throw error;
    }
    const projectId = call.projectOf?.(result) ?? call.projectId;
    const taskId = call.taskOf?.(result) ?? null;
    await this.#record(caller, call.tool, projectId, started, null);
    await this.#seen(caller, {
      userId: caller.actor.userId,
      tool: call.tool,
      at: started,
      projectId,
      taskId,
      effect: taskId === null ? null : (call.session ?? null),
    });
    return result;
  }

  async #seen(caller: AgentCaller, call: AgentCallSeen): Promise<void> {
    try {
      await this.#deps.activity.seen(call);
    } catch (error) {
      this.#deps.logger.error(
        {
          tool: call.tool,
          tokenId: caller.tokenId,
          err: error instanceof Error ? error.message : String(error),
        },
        'agent activity could not be recorded',
      );
    }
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
