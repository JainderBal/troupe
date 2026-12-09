import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentTokenText, base32, TOKEN_PREFIX_BYTES, TOKEN_SECRET_BYTES } from './agent-tokens.js';
import {
  connectCommand,
  isPlainUrl,
  MCP_SERVER_NAME,
  shellSafe,
  taskCommand,
  taskPrompt,
} from './claude-code.js';

/** A token made for this test run, like every secret in tests. */
function freshToken(): string {
  return agentTokenText(
    base32(randomBytes(TOKEN_PREFIX_BYTES)),
    base32(randomBytes(TOKEN_SECRET_BYTES)),
  );
}

/**
 * The words a POSIX shell makes of a command line: `sh` runs it with `claude` standing for a
 * function that prints each argument it gets, so nothing else runs.
 */
function argumentsOf(command: string): string[] {
  const output = execFileSync('sh', ['-c', `claude() { printf '%s\\0' "$@"; }\n${command}`], {
    encoding: 'utf8',
  });
  return output.split('\0').slice(0, -1);
}

/**
 * How `claude mcp add` reads its arguments, from `claude mcp add --help` (Claude Code 2.1):
 * `Usage: claude mcp add [options] <name> <commandOrUrl> [args...]`, where `-t, --transport`
 * and `-s, --scope` take one value and `-H, --header <header...>` takes every value up to the
 * next option.
 */
function readAsMcpAdd(args: readonly string[]) {
  expect(args.slice(0, 2)).toEqual(['mcp', 'add']);
  const rest = args.slice(2);
  const options: Record<string, string[]> = {};
  const positional: string[] = [];
  for (let n = 0; n < rest.length; n += 1) {
    const word = rest[n]!;
    if (word === '--transport' || word === '--scope') {
      options[word] = [rest[(n += 1)]!];
    } else if (word === '--header') {
      const values: string[] = [];
      while (n + 1 < rest.length && !rest[n + 1]!.startsWith('-')) values.push(rest[(n += 1)]!);
      options[word] = values;
    } else if (word.startsWith('-')) {
      throw new Error(`claude mcp add has no option ${word}`);
    } else {
      positional.push(word);
    }
  }
  return { options, positional };
}

describe('connectCommand', () => {
  it('adds Troupe as an HTTP MCP server for every folder, with the token in a header', () => {
    const token = freshToken();
    const command = connectCommand('https://api.troupe-fixture.dev', token);
    expect(command).toBe(
      `claude mcp add --transport http troupe https://api.troupe-fixture.dev/mcp --scope user ` +
        `--header "Authorization: Bearer ${token}"`,
    );

    const { options, positional } = readAsMcpAdd(argumentsOf(command));
    expect(positional).toEqual([MCP_SERVER_NAME, 'https://api.troupe-fixture.dev/mcp']);
    expect(options).toEqual({
      '--transport': ['http'],
      '--scope': ['user'],
      '--header': [`Authorization: Bearer ${token}`],
    });
  });

  it('works with a local server and an API under a path', () => {
    const token = freshToken();
    for (const [apiUrl, endpoint] of [
      ['http://localhost:4000', 'http://localhost:4000/mcp'],
      ['https://troupe-fixture.dev/api_v2', 'https://troupe-fixture.dev/api_v2/mcp'],
    ] as const) {
      expect(argumentsOf(connectCommand(apiUrl, token))).toContain(endpoint);
    }
  });

  it('takes only a plain address and a whole agent token', () => {
    const token = freshToken();
    for (const apiUrl of [
      'https://api.troupe-fixture.dev/',
      'https://api.troupe-fixture.dev?x=1',
      'https://api.troupe-fixture.dev/#top',
      'https://user:pass@api.troupe-fixture.dev',
      'http://[::1]:4000',
      'https://api.troupe-fixture.dev/$(echo hi)',
      'https://api.troupe-fixture.dev/a b',
      'ftp://api.troupe-fixture.dev',
    ]) {
      expect(isPlainUrl(apiUrl)).toBe(false);
      expect(() => connectCommand(apiUrl, token)).toThrow(/API address/);
    }
    for (const notToken of ['', 'trp_', `${token}"`, token.toUpperCase(), '$(echo hi)']) {
      expect(() => connectCommand('https://api.troupe-fixture.dev', notToken)).toThrow(
        /agent token/,
      );
    }
  });
});

describe('the task command', () => {
  it('asks Claude Code to work on the task by its reference, with its title', () => {
    const task = { number: 12, title: 'Cut the trailer' };
    expect(taskPrompt(task)).toBe('Work on Troupe task T-12: Cut the trailer');
    expect(taskCommand(task)).toBe('claude "Work on Troupe task T-12: Cut the trailer"');
    expect(argumentsOf(taskCommand(task))).toEqual(['Work on Troupe task T-12: Cut the trailer']);
  });

  it('keeps a title to what it says: nothing in it runs, expands or ends the line', () => {
    const title =
      'Fix "the" $HOME `echo hi` $(echo hi) path\\to it! 100% %PATH% “smart”' +
      '\nnext line ‮evil​';
    const prompt = taskPrompt({ number: 3, title });
    expect(prompt).toBe(
      'Work on Troupe task T-3: Fix the HOME echo hi (echo hi) path to it 100 PATH smart next ' +
        'line evil',
    );
    expect(argumentsOf(taskCommand({ number: 3, title }))).toEqual([prompt]);
    // Words a shell leaves alone inside double quotes stay.
    expect(shellSafe("Grace's cut: 4K & 24 fps; *final* (v2) <no> {a,b} ~ # ^ | ?")).toBe(
      "Grace's cut: 4K & 24 fps; *final* (v2) <no> {a,b} ~ # ^ | ?",
    );
  });

  it('leaves out a title with nothing left to show', () => {
    expect(taskPrompt({ number: 7, title: '$$$ "" ``' })).toBe('Work on Troupe task T-7');
  });
});
