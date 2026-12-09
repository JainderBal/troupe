import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_IDLE_AFTER_MS } from '../../domain/agent-sessions.js';
import { signedInAs } from '../../testing/identity.js';
import { closeMcpClients, createMcpTestbed, ERAS, outputOf } from '../../testing/mcp.js';
import { addMember, TEST_API_URL } from '../../testing/projects.js';
import { argumentsTo } from '../../testing/shell.js';

afterEach(closeMcpClients);

interface SessionBody {
  person: { userId: string } | null;
  task: { id: string; ref: string };
  status: string;
  startedAt: string;
  lastSeenAt: string;
  finishedAt: string | null;
  toolCallCount: number;
  lastTool: string;
}

/**
 * What `claude mcp add` gets from the connect command when a person pastes it: the server's name
 * and address, and the header with their token.
 */
function addedServer(command: string) {
  const args = argumentsTo('claude', command);
  expect(args.slice(0, 2)).toEqual(['mcp', 'add']);
  const header = args[args.indexOf('--header') + 1] ?? '';
  const colon = header.indexOf(': ');
  return {
    name: args[args.indexOf('http') + 1],
    url: args[args.indexOf('http') + 2] ?? '',
    headers: { [header.slice(0, colon)]: header.slice(colon + 2) },
  };
}

/** A project of Ada's with Grace and Alan in it, and a task for Grace. */
async function workspace() {
  const testbed = createMcpTestbed();
  const { api, userId, project, projects: memory } = testbed;
  const people = {
    ada: await userId('ada'),
    grace: await userId('grace'),
    alan: await userId('alan'),
  };
  const spring = await project('ada', 'Spring launch');
  await addMember(memory, spring, people.grace);
  await addMember(memory, spring, people.alan);
  const trailer = (await api('POST', `/api/v1/projects/${spring}/tasks`, 'ada', {
    title: 'Cut the trailer',
    assigneeId: people.grace,
  })) as { id: string };
  const activity = async (name: string) =>
    (
      (await api('GET', `/api/v1/projects/${spring}/agent-activity`, name)) as {
        items: SessionBody[];
      }
    ).items;
  return { ...testbed, people, spring, trailer, activity };
}

describe.each(ERAS)('agent activity, %s era', (era) => {
  it('connects with the pasted command, and shows the session as it works, idles and finishes', async () => {
    const { api, app, connectTo, clock, people, spring, trailer, activity } = await workspace();
    const { command } = (await api('POST', '/api/v1/me/claude-code/connect', 'grace')) as {
      command: string;
    };
    const server = addedServer(command);
    expect(server).toMatchObject({ name: 'troupe', url: `${TEST_API_URL}/mcp` });
    const grace = await connectTo(server.url, server.headers, era);
    expect(outputOf(await grace.callTool({ name: 'whoami', arguments: {} }))).toMatchObject({
      person: { id: people.grace },
    });

    // The prompt from the task's command is all Claude Code needs to find the task.
    const { prompt } = (await api(
      'GET',
      `/api/v1/projects/${spring}/tasks/${trailer.id}/claude-code-command`,
      'grace',
    )) as { prompt: string };
    expect(prompt).toBe('Work on Troupe task T-1: Cut the trailer');
    const taskRef = /task (T-\d+)/.exec(prompt)?.[1] ?? '';
    await grace.callTool({ name: 'get_task_brief', arguments: { taskRef } });
    expect(await activity('ada')).toEqual([]);

    await grace.callTool({ name: 'start_work', arguments: { taskRef } });
    clock.advance({ minutes: 3 });
    const update = 'Rough cut is up. Music still to clear.';
    await grace.callTool({ name: 'post_update', arguments: { taskRef, body: update } });
    clock.advance({ minutes: 2 });
    await grace.callTool({
      name: 'read_chat',
      arguments: { projectId: spring, channel: 'project' },
    });
    const working = await activity('alan');
    expect(working).toEqual([
      {
        id: expect.any(String) as string,
        person: expect.objectContaining({ userId: people.grace }) as unknown,
        task: expect.objectContaining({ id: trailer.id, ref: 'T-1' }) as unknown,
        status: 'working',
        startedAt: '2026-02-01T10:00:00.000Z',
        lastSeenAt: '2026-02-01T10:05:00.000Z',
        finishedAt: null,
        toolCallCount: 3,
        lastTool: 'read_chat',
      },
    ]);
    // Only what happened and when: nothing a call sent.
    expect(JSON.stringify(working)).not.toContain('Rough cut');

    clock.advance({ ms: AGENT_IDLE_AFTER_MS });
    expect((await activity('ada')).map(({ status }) => status)).toEqual(['idle']);

    const finished = outputOf(
      await grace.callTool({
        name: 'finish_work',
        arguments: { taskRef, summary: 'Trailer is done.' },
      }),
    );
    expect(finished).toMatchObject({ task: { status: 'done' } });
    expect(await activity('grace')).toMatchObject([
      {
        status: 'finished',
        toolCallCount: 4,
        lastTool: 'finish_work',
        lastSeenAt: '2026-02-01T10:35:00.000Z',
        finishedAt: '2026-02-01T10:35:00.000Z',
      },
    ]);

    // People outside the project see none of it.
    const outside = await app.request(`/api/v1/projects/${spring}/agent-activity`, {
      headers: signedInAs('linus'),
    });
    expect(outside.status).toBe(404);
  });

  it('keeps refused calls out of a session, but counts them towards one working', async () => {
    const { api, connect, issue, clock, people, spring, activity } = await workspace();
    await api('POST', `/api/v1/projects/${spring}/tasks`, 'ada', {
      title: 'Book the bus',
      assigneeId: people.grace,
    });
    const { secret } = await issue('grace');
    const grace = await connect(secret, era);

    // T-9 does not exist: no session starts.
    const missing = await grace.callTool({ name: 'start_work', arguments: { taskRef: 'T-9' } });
    expect(missing.isError).toBe(true);
    expect(await activity('ada')).toEqual([]);

    outputOf(await grace.callTool({ name: 'start_work', arguments: { taskRef: 'T-2' } }));
    clock.advance({ minutes: 1 });
    const refused = await grace.callTool({
      name: 'post_to_chat',
      arguments: { projectId: spring, channel: 'project', body: '' },
    });
    expect(refused.isError).toBe(true);
    expect(await activity('ada')).toMatchObject([
      { task: { ref: 'T-2' }, status: 'working', toolCallCount: 2, lastTool: 'post_to_chat' },
    ]);
  });
});
