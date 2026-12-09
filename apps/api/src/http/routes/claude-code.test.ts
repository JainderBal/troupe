import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AGENT_IDLE_AFTER_MS } from '../../domain/agent-sessions.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember, TEST_API_URL } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ConnectionBody {
  command: string;
  tokenId: string;
}

async function setup() {
  const { app, projects, clock, logger } = createTestApp();
  const call = (
    method: string,
    path: string,
    name: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const idOf = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const grace = await idOf('grace');
  await addMember(projects, projectId, grace);
  const task = await call('POST', `/api/v1/projects/${projectId}/tasks`, 'ada', {
    title: 'Cut the `final` trailer',
  });
  const { id: taskId } = (await task.json()) as { id: string };
  return { call, clock, logger, projects, projectId, taskId, grace };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('Claude Code routes', () => {
  it('connects Claude Code with a command shown once, which the person can revoke', async () => {
    const { call, logger } = await setup();
    const connected = await call('POST', '/api/v1/me/claude-code/connect', 'grace');
    expect(connected.status).toBe(201);
    expect(connected.headers.get('cache-control')).toBe('no-store');
    const { command, tokenId } = (await connected.json()) as ConnectionBody;
    expect(command).toMatch(
      new RegExp(
        `^claude mcp add --transport http troupe ${TEST_API_URL}/mcp --scope user ` +
          '--header "Authorization: Bearer trp_[a-z2-7]{8}_[a-z2-7]{32}"$',
      ),
    );
    const token = command.slice(command.indexOf('trp_'), -1);
    expect(JSON.stringify(logger.entries)).not.toContain(token);

    const listed = await call('GET', '/api/v1/me/tokens', 'grace');
    expect(((await listed.json()) as { items: unknown[] }).items).toEqual([
      expect.objectContaining({ id: tokenId, name: 'Claude Code', project: null }),
    ]);
    expect((await call('DELETE', `/api/v1/me/tokens/${tokenId}`, 'grace')).status).toBe(204);
  });

  it('names and limits the token as asked, and refuses what is not right', async () => {
    const { call, projectId } = await setup();
    const named = await call('POST', '/api/v1/me/claude-code/connect', 'grace', {
      name: 'Studio iMac',
      projectId,
      expiresInDays: 7,
    });
    expect(named.status).toBe(201);
    const { tokenId } = (await named.json()) as ConnectionBody;
    const listed = await call('GET', '/api/v1/me/tokens', 'grace');
    expect(((await listed.json()) as { items: unknown[] }).items).toEqual([
      expect.objectContaining({
        id: tokenId,
        name: 'Studio iMac',
        project: { id: projectId, title: 'Spring launch' },
        expiresAt: '2026-02-08T10:00:00.000Z',
      }),
    ]);

    const connect = (name: string, body: unknown) =>
      call('POST', '/api/v1/me/claude-code/connect', name, body);
    expect((await problemOf(await connect('grace', { expiresInDays: 0 }), 422)).code).toBe(
      'token_invalid',
    );
    expect((await problemOf(await connect('linus', { projectId }), 404)).code).toBe(
      'project_not_found',
    );
    expect((await problemOf(await connect('grace', { scope: 'project' }), 400)).code).toBe(
      'invalid_request',
    );
  });

  it('never replays the command: a retry with the same key is refused', async () => {
    const { call } = await setup();
    const key = { 'Idempotency-Key': randomUUID() };
    const first = await call('POST', '/api/v1/me/claude-code/connect', 'grace', {}, key);
    expect(first.status).toBe(201);
    const retry = await call('POST', '/api/v1/me/claude-code/connect', 'grace', {}, key);
    expect((await problemOf(retry, 409)).code).toBe('idempotency_response_not_kept');
    const listed = await call('GET', '/api/v1/me/tokens', 'grace');
    expect(((await listed.json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('gives any member the command that starts Claude Code on a task', async () => {
    const { call, projectId, taskId } = await setup();
    const path = `/api/v1/projects/${projectId}/tasks/${taskId}/claude-code-command`;
    for (const name of ['ada', 'grace']) {
      const response = await call('GET', path, name);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        taskId,
        ref: 'T-1',
        prompt: 'Work on Troupe task T-1: Cut the final trailer',
        command: 'claude "Work on Troupe task T-1: Cut the final trailer"',
      });
    }
    expect((await problemOf(await call('GET', path, 'linus'), 404)).code).toBe('project_not_found');
    const unknown = `/api/v1/projects/${projectId}/tasks/${randomUUID()}/claude-code-command`;
    expect((await problemOf(await call('GET', unknown, 'ada'), 404)).code).toBe('task_not_found');
    const malformed = `/api/v1/projects/${projectId}/tasks/T-1/claude-code-command`;
    expect((await problemOf(await call('GET', malformed, 'ada'), 400)).code).toBe(
      'invalid_request',
    );
  });

  it("shows members whose Claude Code is working on what, and how it's going", async () => {
    const { call, clock, projects, projectId, taskId, grace } = await setup();
    const activity = `/api/v1/projects/${projectId}/agent-activity`;
    expect(await (await call('GET', activity, 'grace')).json()).toEqual({
      items: [],
      nextCursor: null,
    });

    await projects.agentActivity.seen({
      userId: grace,
      tool: 'start_work',
      at: clock.now(),
      projectId,
      taskId,
      effect: 'start',
    });
    clock.advance({ minutes: 4 });
    await projects.agentActivity.seen({
      userId: grace,
      tool: 'post_update',
      at: clock.now(),
      projectId,
      taskId,
      effect: null,
    });
    const working = await call('GET', activity, 'ada');
    expect(working.status).toBe(200);
    expect(await working.json()).toEqual({
      items: [
        {
          id: expect.any(String) as string,
          person: { userId: grace, displayName: 'grace', handle: null, avatarUrl: null },
          task: expect.objectContaining({ id: taskId, ref: 'T-1' }) as unknown,
          status: 'working',
          startedAt: '2026-02-01T10:00:00.000Z',
          lastSeenAt: '2026-02-01T10:04:00.000Z',
          finishedAt: null,
          toolCallCount: 2,
          lastTool: 'post_update',
        },
      ],
      nextCursor: null,
    });

    clock.advance({ ms: AGENT_IDLE_AFTER_MS });
    const idle = (await (await call('GET', activity, 'grace')).json()) as {
      items: { status: string }[];
    };
    expect(idle.items.map(({ status }) => status)).toEqual(['idle']);
    expect((await problemOf(await call('GET', activity, 'linus'), 404)).code).toBe(
      'project_not_found',
    );
    expect((await problemOf(await call('GET', `${activity}?cursor=nope`, 'ada'), 422)).code).toBe(
      'invalid_cursor',
    );
  });
});
