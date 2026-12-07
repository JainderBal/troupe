import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ReadStateBody {
  channelId: string;
  lastReadMessageId: string | null;
  lastReadMessageAt: string | null;
}

interface UnreadBody {
  unread: number;
  mentions: number;
  projects: {
    projectId: string;
    unread: number;
    mentions: number;
    channels: {
      channelId: string;
      kind: string;
      taskId: string | null;
      unread: number;
      mentions: number;
    }[];
  }[];
}

async function setup() {
  const testApp = createTestApp();
  const { app, projects, clock } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const idOf = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const project = `/api/v1/projects/${projectId}`;
  await addMember(projects, projectId, await idOf('grace'));
  const listed = await call('GET', `${project}/channels`, 'ada');
  const [general, lane] = ((await listed.json()) as { items: { id: string }[] }).items;
  const post = async (name: string, body = 'Cut is up') => {
    clock.advance({ minutes: 1 });
    const response = await call('POST', `${project}/channels/${general!.id}/messages`, name, {
      body,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; createdAt: string };
  };
  const unread = async (name: string) => {
    const response = await call('GET', '/api/v1/me/unread', name);
    expect(response.status).toBe(200);
    return (await response.json()) as UnreadBody;
  };
  return { call, post, unread, project, projectId, general: general!, lane: lane! };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('read state routes', () => {
  it('counts what is unread, and marks a channel read up to a message or its latest', async () => {
    const { call, post, unread, project, projectId, general } = await setup();
    const first = await post('grace');
    const latest = await post('grace');
    const channel = { channelId: general.id, kind: 'project', taskId: null };

    expect(await unread('ada')).toEqual({
      unread: 2,
      mentions: 0,
      projects: [
        { projectId, unread: 2, mentions: 0, channels: [{ ...channel, unread: 2, mentions: 0 }] },
      ],
    });
    const partly = await call('POST', `${project}/channels/${general.id}/read`, 'ada', {
      messageId: first.id,
    });
    expect(partly.status).toBe(200);
    expect((await partly.json()) as ReadStateBody).toEqual({
      channelId: general.id,
      lastReadMessageId: first.id,
      lastReadMessageAt: first.createdAt,
    });
    expect((await unread('ada')).unread).toBe(1);
    // No body reads up to the latest.
    const all = await call('POST', `${project}/channels/${general.id}/read`, 'ada');
    expect(all.status).toBe(200);
    expect(((await all.json()) as ReadStateBody).lastReadMessageId).toBe(latest.id);
    expect(await unread('ada')).toEqual({ unread: 0, mentions: 0, projects: [] });
  });

  it('marks every channel read, and an empty one shows nothing read', async () => {
    const { call, post, unread, project, lane } = await setup();
    await post('grace');

    const empty = await call('POST', `${project}/channels/${lane.id}/read`, 'ada', {});
    expect(await empty.json()).toEqual({
      channelId: lane.id,
      lastReadMessageId: null,
      lastReadMessageAt: null,
    });
    const all = await call('POST', `${project}/channels/read`, 'ada');
    expect(all.status).toBe(204);
    expect((await unread('ada')).unread).toBe(0);
  });

  it('refuses malformed requests, unseen channels and unknown messages', async () => {
    const { call, project, general, lane } = await setup();
    const read = (channelId: string, body: unknown, name = 'ada') =>
      call('POST', `${project}/channels/${channelId}/read`, name, body);

    expect((await read(general.id, { messageId: 'first' })).status).toBe(400);
    expect((await read(general.id, { messageId: null })).status).toBe(400);
    expect((await read(general.id, { upTo: 'latest' })).status).toBe(400);
    const lanes = await read(lane.id, {}, 'grace');
    expect(lanes.status).toBe(404);
    expect((await problemOf(lanes)).code).toBe('channel_not_found');
    const unknown = await read(general.id, { messageId: '00000000-0000-7000-8000-00000000abcd' });
    expect(unknown.status).toBe(404);
    expect((await problemOf(unknown)).code).toBe('message_not_found');
  });
});
