import { afterEach, describe, expect, it } from 'vitest';
import { projectStream } from '../../domain/events.js';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import { SseReader } from '../../testing/sse.js';
import type { Problem } from '../problem.js';

interface Ready {
  stream: string;
  position: number;
  reset: boolean;
  heartbeatMs: number;
}

interface RealtimeEvent {
  sequence: number;
  id: string;
  type: string;
  projectId: string | null;
  actorId: string;
  via: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

const readers: SseReader[] = [];
afterEach(async () => {
  for (const reader of readers.splice(0)) await reader.cancel();
});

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
  const grace = await addMember(projects, projectId, await idOf('grace'));
  const channels = async (name: string) =>
    ((await (await call('GET', `${project}/channels`, name)).json()) as { items: { id: string }[] })
      .items;
  const [general] = await channels('ada');
  const post = async (name: string, channelId = general!.id, body = 'Cut is up') => {
    clock.advance({ minutes: 1 });
    const response = await call('POST', `${project}/channels/${channelId}/messages`, name, {
      body,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string };
  };
  const ticket = async (name: string) => {
    const response = await call('POST', '/api/v1/realtime/tickets', name);
    expect(response.status).toBe(201);
    return ((await response.json()) as { ticket: string }).ticket;
  };
  const streamPath = `/api/v1/realtime/projects/${projectId}/stream`;
  /** Opens a stream as the person, with a fresh ticket. */
  const open = async (
    name: string,
    options: {
      path?: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const query = new URLSearchParams({ ticket: await ticket(name), ...options.query });
    const response = await app.request(`${options.path ?? streamPath}?${query.toString()}`, {
      headers: options.headers,
    });
    expect(response.status).toBe(200);
    const reader = new SseReader(response);
    readers.push(reader);
    return { response, reader };
  };
  const head = () => projects.outbox.streamHead(projectStream(projectId));
  await projects.relayActivity();
  return {
    ...testApp,
    call,
    projectId,
    project,
    grace,
    channels,
    post,
    ticket,
    streamPath,
    open,
    head,
  };
}

describe('realtime routes', () => {
  it('gives a signed-in person a ticket, not to be cached', async () => {
    const { call } = await setup();
    const response = await call('POST', '/api/v1/realtime/tickets', 'grace');

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as { ticket: string; expiresAt: string };
    expect(body.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt).toBe('2026-02-01T10:00:30.000Z');
  });

  it("streams a project's events to a member, once each, as the relay numbers them", async () => {
    const { open, post, projects, head, projectId } = await setup();
    const { response, reader } = await open('ada');
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    const start = await head();
    const ready = await reader.next();
    expect(ready).toEqual({
      event: 'ready',
      id: String(start),
      data: JSON.stringify({
        stream: `project:${projectId}`,
        position: start,
        reset: false,
        heartbeatMs: 25_000,
      }),
    });
    const message = await post('grace');
    await projects.relayActivity();

    const event = await reader.next();
    expect(event).toMatchObject({ event: 'message', id: String(start + 1) });
    expect(JSON.parse(event!.data)).toEqual({
      sequence: start + 1,
      id: expect.any(String) as string,
      type: 'message.posted',
      projectId,
      actorId: expect.any(String) as string,
      via: 'web',
      payload: expect.objectContaining({ messageId: message.id }) as Record<string, unknown>,
      occurredAt: '2026-02-01T10:01:00.000Z',
    } satisfies RealtimeEvent);
  });

  it('stops following when the client goes away', async () => {
    const { open, projects } = await setup();
    const { reader } = await open('ada');
    await reader.json<Ready>('ready');
    expect(projects.realtime.openStreams).toBe(1);

    await reader.cancel();
    await expect.poll(() => projects.realtime.openStreams).toBe(0);
  });

  it('needs a ticket that was not used: 400 without one, 401 once used or made up', async () => {
    const { app, ticket, streamPath, logger } = await setup();
    const missing = await app.request(streamPath);
    expect(missing.status).toBe(400);

    const used = await ticket('ada');
    const first = await app.request(`${streamPath}?ticket=${used}`);
    expect(first.status).toBe(200);
    readers.push(new SseReader(first));
    for (const value of [used, 'made-up']) {
      const refused = await app.request(`${streamPath}?ticket=${value}`);
      expect(refused.status).toBe(401);
      expect(((await refused.json()) as Problem).code).toBe('ticket_invalid');
    }
    // Only paths are logged: tickets stay out of the logs.
    expect(JSON.stringify(logger.entries)).not.toContain(used);
  });

  it("is a 404 for a project the person is not in, and a 400 for one that isn't an id", async () => {
    const { app, ticket, projectId } = await setup();
    const stranger = await app.request(
      `/api/v1/realtime/projects/${projectId}/stream?ticket=${await ticket('linus')}`,
    );
    expect(stranger.status).toBe(404);
    expect(((await stranger.json()) as Problem).code).toBe('project_not_found');

    const malformed = await app.request(
      `/api/v1/realtime/projects/not-an-id/stream?ticket=${await ticket('ada')}`,
    );
    expect(malformed.status).toBe(400);
  });

  it('resumes after lastEventId, or the Last-Event-ID header, and refuses one that is not a number', async () => {
    const { app, open, post, projects, head, ticket, streamPath } = await setup();
    await post('grace');
    await post('ada');
    await projects.relayActivity();
    const now = await head();

    const byQuery = await open('ada', { query: { lastEventId: String(now - 2) } });
    expect(await byQuery.reader.json<Ready>('ready')).toMatchObject({ position: now - 2 });
    expect((await byQuery.reader.json<RealtimeEvent>()).sequence).toBe(now - 1);
    expect((await byQuery.reader.json<RealtimeEvent>()).sequence).toBe(now);

    const byHeader = await open('ada', { headers: { 'Last-Event-ID': String(now - 1) } });
    expect(await byHeader.reader.json<Ready>('ready')).toMatchObject({ position: now - 1 });
    expect((await byHeader.reader.json<RealtimeEvent>()).sequence).toBe(now);

    const invalid = await app.request(`${streamPath}?ticket=${await ticket('ada')}&lastEventId=x`);
    expect(invalid.status).toBe(422);
    expect(((await invalid.json()) as Problem).code).toBe('invalid_last_event_id');
  });

  it("follows the person's own events, such as their lane, at /me/stream", async () => {
    const { open, post, projects, channels } = await setup();
    const { reader } = await open('grace', { path: '/api/v1/realtime/me/stream' });
    expect(await reader.json<Ready>('ready')).toMatchObject({ position: 0, reset: false });
    const [, lane] = await channels('grace');
    await post('grace');
    const note = await post('grace', lane!.id, 'Note to self');
    await projects.relayActivity();

    const event = await reader.json<RealtimeEvent>();
    expect(event).toMatchObject({ sequence: 1, type: 'message.posted' });
    expect(event.payload).toMatchObject({ messageId: note.id });
  });

  it('tells a member who was removed, then closes their stream', async () => {
    const { open, call, project, projects, grace } = await setup();
    const { reader } = await open('grace');
    await reader.json<Ready>('ready');

    const removed = await call('DELETE', `${project}/members/${grace.id}`, 'ada');
    expect(removed.status).toBe(204);
    await projects.relayActivity();
    expect(await reader.json<RealtimeEvent>()).toMatchObject({ type: 'member.left' });
    expect(await reader.json<{ reason: string }>('closed')).toMatchObject({
      reason: 'access_ended',
    });
    expect(await reader.next()).toBeNull();
  });

  it('lets the web app read streams across origins, and send Last-Event-ID', async () => {
    const { app, ticket, streamPath } = await setup();
    const preflight = await app.request(streamPath, {
      method: 'OPTIONS',
      headers: {
        Origin: TEST_WEB_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'last-event-id',
      },
    });
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Last-Event-ID');

    const response = await app.request(`${streamPath}?ticket=${await ticket('ada')}`, {
      headers: { Origin: TEST_WEB_ORIGIN },
    });
    readers.push(new SseReader(response));
    expect(response.headers.get('access-control-allow-origin')).toBe(TEST_WEB_ORIGIN);
  });
});
