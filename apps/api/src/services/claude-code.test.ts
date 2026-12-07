import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import {
  addMember,
  createMemoryProjects,
  type MemoryProjects,
  TEST_API_URL,
} from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { ClaudeCodeService, DEFAULT_CONNECTION_NAME } from './claude-code.js';

describe('ClaudeCodeService', () => {
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let linus: Actor;
  let spring: Project;
  let trailer: Task;

  beforeEach(async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, spring.id, grace.userId);
    trailer = await memory.tasks.create(ada, spring.id, { title: 'Cut the "final" trailer' });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** The token in a connect command. */
  function tokenIn(command: string): string {
    const token = /Bearer (trp_[a-z2-7_]+)"$/.exec(command)?.[1];
    if (token === undefined) throw new Error('no token in the command');
    return token;
  }

  it('connects Claude Code with a new token, in a command shown once and never logged', async () => {
    const { tokenId, command } = await memory.claudeCode.connect(grace);
    const token = tokenIn(command);
    expect(command).toBe(
      `claude mcp add --transport http troupe ${TEST_API_URL}/mcp --scope user ` +
        `--header "Authorization: Bearer ${token}"`,
    );

    // The token is the person's, named for what it is for, and it works.
    const [listed] = await memory.agentTokens.list(grace);
    expect(listed?.token).toMatchObject({
      id: tokenId,
      name: DEFAULT_CONNECTION_NAME,
      projectId: null,
      expiresAt: null,
    });
    expect(await memory.agentTokens.authenticate(`Bearer ${token}`)).toMatchObject({
      ok: true,
      actor: { userId: grace.userId, via: 'claude_code' },
    });
    expect(JSON.stringify(logger.entries)).not.toContain(token);
  });

  it('names and limits the token as asked', async () => {
    const { tokenId } = await memory.claudeCode.connect(grace, {
      name: 'Studio iMac',
      projectId: spring.id,
      expiresInDays: 30,
    });
    const [listed] = await memory.agentTokens.list(grace);
    expect(listed).toMatchObject({
      token: { id: tokenId, name: 'Studio iMac', projectId: spring.id },
      project: { id: spring.id, title: 'Spring launch' },
    });
    expect(listed?.token.expiresAt).toEqual(new Date('2026-03-03T10:00:00.000Z'));
  });

  it('is for people: not for agents, and only in their own projects', async () => {
    await expect(memory.claudeCode.connect({ ...grace, via: 'claude_code' })).rejects.toMatchObject(
      { code: 'agent_not_allowed' },
    );
    await expect(memory.claudeCode.connect(linus, { projectId: spring.id })).rejects.toMatchObject({
      code: 'project_not_found',
    });
    await expect(memory.claudeCode.connect(grace, { name: ' ' })).rejects.toMatchObject({
      code: 'token_invalid',
    });
    expect(await memory.agentTokens.list(grace)).toEqual([]);
  });

  it('starts Claude Code on a task by its reference, for any member', async () => {
    for (const actor of [ada, grace, { ...grace, via: 'claude_code' as const }]) {
      expect(await memory.claudeCode.taskCommand(actor, spring.id, trailer.id)).toEqual({
        task: trailer,
        prompt: 'Work on Troupe task T-1: Cut the final trailer',
        command: 'claude "Work on Troupe task T-1: Cut the final trailer"',
      });
    }
    await expect(memory.claudeCode.taskCommand(linus, spring.id, trailer.id)).rejects.toMatchObject(
      { code: 'project_not_found' },
    );
    await expect(memory.claudeCode.taskCommand(ada, spring.id, 'T-1')).rejects.toMatchObject({
      code: 'task_not_found',
    });
  });

  it('needs an API address that can go in a command as it is', () => {
    const deps = { agentTokens: memory.agentTokens, board: memory.tasks };
    expect(() => new ClaudeCodeService({ ...deps, apiUrl: 'http://[::1]:4000' })).toThrow(
      /PUBLIC_API_URL/,
    );
    expect(
      () => new ClaudeCodeService({ ...deps, apiUrl: 'https://api.troupe-fixture.dev' }),
    ).not.toThrow();
  });
});
