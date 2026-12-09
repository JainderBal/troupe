import { connectCommand, isPlainUrl, taskCommand, taskPrompt } from '../domain/claude-code.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { AgentTokenService } from './agent-tokens.js';
import type { TaskService } from './tasks.js';

export interface ClaudeCodeServiceDeps {
  readonly agentTokens: AgentTokenService;
  readonly board: TaskService;
  /** Troupe's public API address, as Claude Code reaches it: plain, with no trailing slash. */
  readonly apiUrl: string;
}

/** What a connection's token is: the name and reach of `POST /me/tokens`, all optional. */
export interface ConnectInput {
  /** Left out, the token is called {@link DEFAULT_CONNECTION_NAME}. */
  readonly name?: string;
  readonly projectId?: string | null;
  readonly expiresInDays?: number | null;
}

/** A connect command, made with a new token: the only copy of either there will ever be. */
export interface ClaudeCodeConnection {
  readonly tokenId: string;
  readonly command: string;
}

/** How a creator starts their Claude Code on a task. */
export interface ClaudeCodeTaskCommand {
  readonly task: Task;
  /** What to ask Claude Code, in a session already open. */
  readonly prompt: string;
  /** The same, as a command that opens one. */
  readonly command: string;
}

/** What a token made to connect Claude Code is called, unless its person says otherwise. */
export const DEFAULT_CONNECTION_NAME = 'Claude Code';

/**
 * The terminal side of bringing your own Claude Code (#30): the command that connects it to
 * Troupe with a new token, and the command that starts it on a task. Troupe makes the commands;
 * the creator runs them, with their own Claude account.
 */
export class ClaudeCodeService {
  readonly #deps: ClaudeCodeServiceDeps;

  constructor(deps: ClaudeCodeServiceDeps) {
    if (!isPlainUrl(deps.apiUrl)) {
      throw new Error('PUBLIC_API_URL cannot go in the claude mcp add command as it is.');
    }
    this.#deps = deps;
  }

  /**
   * Makes an agent token and the `claude mcp add` command that gives it to Claude Code. The
   * command holds the token, so it is returned this once and never logged.
   *
   * @throws Forbidden `agent_not_allowed`: an agent never connects another
   * @throws Validation `token_invalid`
   * @throws NotFound `project_not_found` for a project the person is not in
   * @throws Conflict `too_many_tokens`
   */
  async connect(actor: Actor, input: ConnectInput = {}): Promise<ClaudeCodeConnection> {
    const { agentTokens, apiUrl } = this.#deps;
    const issued = await agentTokens.create(actor, {
      name: input.name ?? DEFAULT_CONNECTION_NAME,
      projectId: input.projectId ?? null,
      expiresInDays: input.expiresInDays ?? null,
    });
    return { tokenId: issued.token.id, command: connectCommand(apiUrl, issued.secret) };
  }

  /**
   * The command that starts Claude Code on a task, for any member.
   *
   * @throws NotFound `task_not_found`, or `project_not_found` for a project the actor is not in
   */
  async taskCommand(
    actor: Actor,
    projectId: string,
    taskId: string,
  ): Promise<ClaudeCodeTaskCommand> {
    const task = await this.#deps.board.get(actor, projectId, taskId);
    return { task, prompt: taskPrompt(task), command: taskCommand(task) };
  }
}
