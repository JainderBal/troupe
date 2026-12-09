import { prefixOf } from './agent-tokens.js';
import { type Task, taskRef } from './tasks.js';

/**
 * The commands a creator pastes in a terminal to work with their own Claude Code (#30): one to
 * connect it to Troupe, once on each computer, and one to start it on a task, in the folder that
 * holds the task's files. Troupe never runs them, and never sees the creator's Claude account:
 * Claude Code signs in on its own.
 */

/** What Claude Code calls Troupe: the name in `claude mcp list` and `/mcp`. */
export const MCP_SERVER_NAME = 'troupe';

/**
 * An address that goes in a command as it is: http(s), a host, maybe a port, and a path of plain
 * segments. No query, fragment, credentials or brackets, and nothing a shell acts on.
 */
const PLAIN_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+)*$/;

/** Whether an API address can go in the connect command unquoted. */
export function isPlainUrl(url: string): boolean {
  return PLAIN_URL.test(url);
}

/**
 * The command that connects a person's Claude Code to Troupe with their agent token: Troupe's
 * MCP endpoint, over HTTP, for every folder on the computer (`--scope user`). The token goes in a
 * header; `--header` takes several values, so it comes last. In the syntax of `claude mcp add`:
 * `claude mcp add [options] <name> <commandOrUrl>`.
 *
 * @param apiUrl Troupe's public API address, without a trailing slash
 * @param token The whole agent token, `trp_…`: the command is shown once, like the token
 */
export function connectCommand(apiUrl: string, token: string): string {
  if (!isPlainUrl(apiUrl)) throw new Error('The API address cannot go in a command as it is.');
  if (prefixOf(token) === null) throw new Error('That is not an agent token.');
  return (
    `claude mcp add --transport http ${MCP_SERVER_NAME} ${apiUrl}/mcp --scope user ` +
    `--header "Authorization: Bearer ${token}"`
  );
}

/**
 * Characters that a shell acts on inside double quotes, in sh, bash, zsh, fish, PowerShell (whose
 * double quotes include the curly ones) or cmd, and those that end or hide a line: controls,
 * invisible formatting, and line and paragraph separators.
 */
const UNSAFE_IN_QUOTES = /["$`\\!%“-‟\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Text that can sit inside double quotes in any shell and mean only itself: the characters above
 * become spaces, and every run of space one space.
 */
export function shellSafe(text: string): string {
  return text.replace(UNSAFE_IN_QUOTES, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * What a creator asks their Claude Code to do with a task: work on it, by its reference. The
 * title, made shell-safe, is there for people to read, and to tell apart tasks with the same
 * reference in different projects.
 */
export function taskPrompt(task: Pick<Task, 'number' | 'title'>): string {
  const title = shellSafe(task.title);
  const prompt = `Work on Troupe task ${taskRef(task)}`;
  return title === '' ? prompt : `${prompt}: ${title}`;
}

/**
 * The command that starts Claude Code on a task, pasted in the folder with the task's files:
 * `claude` with the task's prompt, for a session that goes on from there.
 */
export function taskCommand(task: Pick<Task, 'number' | 'title'>): string {
  return `claude "${taskPrompt(task)}"`;
}
