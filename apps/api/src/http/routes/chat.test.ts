import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ChannelBody {
  id: string;
  projectId: string;
  kind: string;
  taskId: string | null;
  taskTitle: string | null;
  ownerId: string | null;
  createdAt: string;
  lastMessageAt: string | null;
}

interface PersonBody {
  userId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
}

interface MessageBody {
  id: string;
  projectId: string;
  channelId: string;
  author: PersonBody | null;
  body: string | null;
  mentions: string[];
  via: string;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  deletedBy: string | null;
  version: number;
}

async function setup() {
  const testApp = createTestApp();
  const { app, projects } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, ifMatch?: string) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const idOf = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const project = `/api/v1/projects/${projectId}`;
  const [ada, grace] = [await idOf('ada'), await idOf('grace')];
  await addMember(projects, projectId, grace);
  const channels = async (name: string, query = '') => {
    const response = await call('GET', `${project}/channels${query}`, name);
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: ChannelBody[] }).items;
  };
  const post = async (name: string, channel: ChannelBody, body: string) => {
    const response = await call('POST', `${project}/channels/${channel.id}/messages`, name, {
      body,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as MessageBody;
  };
  return { ...testApp, call, channels, post, project, projectId, ada, grace };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('chat routes', () => {
  it("lists the project's channel and the caller's lane", async () => {
    const { channels, projectId, grace } = await setup();

    const [general, lane, ...rest] = await channels('grace');

    expect(general).toEqual({
      id: expect.any(String) as string,
      projectId,
      kind: 'project',
      taskId: null,
      taskTitle: null,
      ownerId: null,
      createdAt: expect.any(String) as string,
      lastMessageAt: null,
    });
    expect(lane).toMatchObject({ kind: 'lane', ownerId: grace, taskTitle: null });
    expect(rest).toEqual([]);
  });

  it("opens a task's thread with its title, and lists it once people talk in it", async () => {
    const { call, channels, post, project } = await setup();
    const created = await call('POST', `${project}/tasks`, 'grace', { title: 'Edit the trailer' });
    const { id: taskId } = (await created.json()) as { id: string };

    const [thread] = await channels('ada', `?taskId=${taskId}`);
    expect(thread).toMatchObject({ kind: 'task', taskId, taskTitle: 'Edit the trailer' });
    expect(await channels('ada')).toHaveLength(2);

    const message = await post('grace', thread!, 'Cut 1 is up');
    const listed = await channels('ada');
    expect(listed[2]).toMatchObject({ id: thread!.id, lastMessageAt: message.createdAt });

    const missing = await call('GET', `${project}/channels?taskId=${crypto.randomUUID()}`, 'ada');
    expect(missing.status).toBe(404);
    expect((await problemOf(missing)).code).toBe('task_not_found');
    const malformed = await call('GET', `${project}/channels?taskId=nope`, 'ada');
    expect(malformed.status).toBe(400);
  });

  it('posts a message with its author, and its version as the ETag', async () => {
    const { call, channels, project, grace } = await setup();
    const [general] = await channels('ada');

    const response = await call('POST', `${project}/channels/${general!.id}/messages`, 'grace', {
      body: '**Cut 2** is up',
    });

    expect(response.status).toBe(201);
    expect(response.headers.get('etag')).toBe('"1"');
    expect(await response.json()).toEqual({
      id: expect.any(String) as string,
      projectId: general!.projectId,
      channelId: general!.id,
      author: {
        userId: grace,
        displayName: expect.any(String) as string,
        handle: null,
        avatarUrl: null,
      },
      body: '**Cut 2** is up',
      mentions: [],
      attachments: [],
      via: 'web',
      createdAt: expect.any(String) as string,
      editedAt: null,
      deletedAt: null,
      deletedBy: null,
      version: 1,
    });
  });

  it('refuses a blank message with 422 and a body that is not text with 400', async () => {
    const { call, channels, project } = await setup();
    const [general] = await channels('ada');
    const path = `${project}/channels/${general!.id}/messages`;

    const blank = await call('POST', path, 'ada', { body: '  ' });
    expect(blank.status).toBe(422);
    expect(await problemOf(blank)).toMatchObject({
      code: 'message_invalid',
      errors: [{ path: 'body', code: 'body_empty' }],
    });
    for (const body of [{}, { body: 12 }, { body: 'Hi', extra: true }]) {
      expect((await call('POST', path, 'ada', body)).status).toBe(400);
    }
  });

  it("answers someone else's lane with the 404 of no channel", async () => {
    const { call, channels, post, project } = await setup();
    const [, lane] = await channels('grace');
    const note = await post('grace', lane!, 'Trim the intro');
    const messages = `${project}/channels/${lane!.id}/messages`;

    for (const [method, path, body] of [
      ['GET', messages, undefined],
      ['POST', messages, { body: 'Hi' }],
      ['PATCH', `${messages}/${note.id}`, { body: 'Hi' }],
      ['DELETE', `${messages}/${note.id}`, undefined],
    ] as const) {
      const response = await call(method, path, 'ada', body, '"1"');
      expect(response.status).toBe(404);
      expect((await problemOf(response)).code).toBe('channel_not_found');
    }
  });

  it('pages messages newest first', async () => {
    const { call, channels, post, project } = await setup();
    const [general] = await channels('ada');
    for (const body of ['One', 'Two', 'Three']) await post('grace', general!, body);
    const path = `${project}/channels/${general!.id}/messages`;

    const first = await call('GET', `${path}?limit=2`, 'ada');
    const page = (await first.json()) as { items: MessageBody[]; nextCursor: string | null };
    expect(page.items.map(({ body }) => body)).toEqual(['Three', 'Two']);

    const next = await call('GET', `${path}?limit=2&cursor=${page.nextCursor}`, 'ada');
    const rest = (await next.json()) as { items: MessageBody[]; nextCursor: string | null };
    expect(rest).toEqual({
      items: [expect.objectContaining({ body: 'One' }) as object],
      nextCursor: null,
    });

    const invalid = await call('GET', `${path}?cursor=nonsense`, 'ada');
    expect(invalid.status).toBe(422);
    expect((await problemOf(invalid)).code).toBe('invalid_cursor');
  });

  it('edits a message against its version, and only its author may', async () => {
    const { call, channels, post, project } = await setup();
    const [general] = await channels('ada');
    const sent = await post('grace', general!, 'Cut 2 is up');
    const path = `${project}/channels/${general!.id}/messages/${sent.id}`;

    const missingVersion = await call('PATCH', path, 'grace', { body: 'Cut 3 is up' });
    expect(missingVersion.status).toBe(400);

    const edited = await call('PATCH', path, 'grace', { body: 'Cut 3 is up' }, '"1"');
    expect(edited.status).toBe(200);
    expect(edited.headers.get('etag')).toBe('"2"');
    expect(await edited.json()).toMatchObject({
      body: 'Cut 3 is up',
      editedAt: expect.any(String) as string,
      version: 2,
    });

    const stale = await call('PATCH', path, 'grace', { body: 'Cut 4 is up' }, '"1"');
    expect(stale.status).toBe(412);
    expect(await problemOf(stale)).toMatchObject({
      code: 'stale_version',
      details: { currentVersion: 2 },
    });

    const byOwner = await call('PATCH', path, 'ada', { body: 'Cut 4 is up' }, '"2"');
    expect(byOwner.status).toBe(403);
    expect((await problemOf(byOwner)).code).toBe('not_allowed');
  });

  it('deletes a message, keeping its place without its words', async () => {
    const { call, channels, post, project, ada } = await setup();
    const [general] = await channels('ada');
    const sent = await post('grace', general!, 'Off topic');
    const path = `${project}/channels/${general!.id}/messages/${sent.id}`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await call('DELETE', path, 'ada')).status).toBe(204);
    }

    const listed = await call('GET', `${project}/channels/${general!.id}/messages`, 'grace');
    const { items } = (await listed.json()) as { items: MessageBody[] };
    expect(items).toEqual([
      {
        ...sent,
        body: null,
        deletedAt: expect.any(String) as string,
        deletedBy: ada,
        version: 2,
      },
    ]);
    const edit = await call('PATCH', path, 'grace', { body: 'Back' }, '"2"');
    expect(edit.status).toBe(409);
    expect((await problemOf(edit)).code).toBe('message_deleted');
  });
});
