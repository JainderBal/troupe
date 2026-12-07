import { describe, expect, it } from 'vitest';
import { NOTIFICATION_TYPES } from '../../domain/notifications.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface NotificationBody {
  id: string;
  type: string;
  project: { id: string; title: string } | null;
  actor: { userId: string; displayName: string } | null;
  via: string;
  data: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
}

interface NotificationPageBody {
  items: NotificationBody[];
  nextCursor: string | null;
}

async function setup() {
  const testApp = createTestApp();
  const { app, clock, projects } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, version?: number) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const me = async (name: string) =>
    (await (await call('GET', '/api/v1/me', name)).json()) as { id: string; version: number };
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const project = `/api/v1/projects/${projectId}`;
  const { id: ada } = await me('ada');
  const { id: grace, version } = await me('grace');
  expect(
    (await call('PATCH', '/api/v1/me/profile', 'grace', { handle: 'grace' }, version)).status,
  ).toBe(200);
  await addMember(projects, projectId, grace);
  const channels = await call('GET', `${project}/channels`, 'ada');
  const [general] = ((await channels.json()) as { items: { id: string }[] }).items;
  /** Ada mentions Grace a minute later than the last time. */
  const mention = async (body: string) => {
    clock.advance({ minutes: 1 });
    const posted = await call('POST', `${project}/channels/${general!.id}/messages`, 'ada', {
      body: `${body}, @grace`,
    });
    expect(posted.status).toBe(201);
    return ((await posted.json()) as { id: string }).id;
  };
  const inbox = async (name: string, query = '') => {
    const response = await call('GET', `/api/v1/me/notifications${query}`, name);
    expect(response.status).toBe(200);
    return (await response.json()) as NotificationPageBody;
  };
  const unread = async (name: string) => {
    const response = await call('GET', '/api/v1/me/notifications/unread-count', name);
    expect(response.status).toBe(200);
    return ((await response.json()) as { count: number }).count;
  };
  return {
    ...testApp,
    call,
    mention,
    inbox,
    unread,
    projectId,
    generalId: general!.id,
    ada,
    grace,
  };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('notification routes', () => {
  it('lists your notifications newest first, with who did it and where, a page at a time', async () => {
    const { projects, mention, inbox, projectId, generalId, ada } = await setup();
    await mention('Cut 1 is up');
    const second = await mention('Cut 2 is up');
    await projects.relayEvents();

    const { items, nextCursor } = await inbox('grace', '?limit=1');
    expect(items).toEqual([
      {
        id: expect.any(String) as string,
        type: 'mentioned',
        project: { id: projectId, title: 'Spring launch' },
        actor: { userId: ada, displayName: 'ada', handle: null, avatarUrl: null },
        via: 'web',
        data: { channelId: generalId, messageId: second, channelKind: 'project', taskId: null },
        createdAt: '2026-02-01T10:02:00.000Z',
        readAt: null,
      },
    ]);
    const rest = await inbox('grace', `?limit=1&cursor=${nextCursor}`);
    expect(rest.items.map(({ createdAt }) => createdAt)).toEqual(['2026-02-01T10:01:00.000Z']);
    expect(rest.nextCursor).toBeNull();
    expect((await inbox('ada')).items).toEqual([]);
  });

  it('counts the unread ones and marks them read, one, up to the newest seen, or all', async () => {
    const { call, projects, mention, inbox, unread } = await setup();
    for (const body of ['One', 'Two', 'Three']) await mention(body);
    await projects.relayEvents();
    const [three, two, one] = (await inbox('grace')).items;
    expect(await unread('grace')).toBe(3);

    const read = await call('POST', `/api/v1/me/notifications/${one!.id}/read`, 'grace');
    expect(read.status).toBe(204);
    expect(await unread('grace')).toBe(2);
    const onlyUnread = await inbox('grace', '?unreadOnly=true');
    expect(onlyUnread.items.map(({ id }) => id)).toEqual([three!.id, two!.id]);
    expect((await inbox('grace', '?unreadOnly=false')).items).toHaveLength(3);

    const upTo = await call('POST', '/api/v1/me/notifications/read-all', 'grace', {
      notificationId: two!.id,
    });
    expect(upTo.status).toBe(204);
    expect(await unread('grace')).toBe(1);
    // No body: every one.
    expect((await call('POST', '/api/v1/me/notifications/read-all', 'grace')).status).toBe(204);
    expect(await unread('grace')).toBe(0);
    const [latest] = (await inbox('grace')).items;
    expect(latest?.readAt).toBe('2026-02-01T10:03:00.000Z');
  });

  it("answers someone else's notification as not found, and a malformed request as 400", async () => {
    const { call, projects, mention, inbox } = await setup();
    await mention('Cut 1 is up');
    await projects.relayEvents();
    const [graces] = (await inbox('grace')).items;

    for (const response of [
      await call('POST', `/api/v1/me/notifications/${graces!.id}/read`, 'ada'),
      await call('POST', '/api/v1/me/notifications/read-all', 'ada', {
        notificationId: graces!.id,
      }),
    ]) {
      expect(response.status).toBe(404);
      expect((await problemOf(response)).code).toBe('notification_not_found');
    }
    for (const response of [
      await call('POST', '/api/v1/me/notifications/nope/read', 'grace'),
      await call('POST', '/api/v1/me/notifications/read-all', 'grace', { notificationId: 'nope' }),
      await call('POST', '/api/v1/me/notifications/read-all', 'grace', { all: true }),
      await call('GET', '/api/v1/me/notifications?unreadOnly=yes', 'grace'),
    ]) {
      expect(response.status).toBe(400);
    }
    const badCursor = await call('GET', '/api/v1/me/notifications?cursor=nonsense', 'grace');
    expect(badCursor.status).toBe(422);
    expect((await problemOf(badCursor)).code).toBe('invalid_cursor');
  });

  it('shows and changes what you are notified about, and how', async () => {
    const { call, projects, mention, inbox } = await setup();
    const shown = await call('GET', '/api/v1/me/notification-preferences', 'grace');
    expect(shown.status).toBe(200);
    expect(await shown.json()).toEqual({
      items: NOTIFICATION_TYPES.map((type) => ({ type, inApp: true, email: true })),
    });

    const changed = await call('PUT', '/api/v1/me/notification-preferences', 'grace', {
      items: [{ type: 'mentioned', inApp: false, email: false }],
    });
    expect(changed.status).toBe(200);
    const { items } = (await changed.json()) as { items: { type: string; inApp: boolean }[] };
    expect(items.find(({ type }) => type === 'mentioned')).toEqual({
      type: 'mentioned',
      inApp: false,
      email: false,
    });
    expect(items).toHaveLength(NOTIFICATION_TYPES.length);

    // Mentions now tell her nothing, in the app or by email.
    await projects.mail.email.clearMailbox();
    await mention('Cut 1 is up');
    await projects.relayEvents();
    expect((await inbox('grace')).items).toEqual([]);
    expect(await projects.mail.email.mailbox()).toEqual([]);
  });

  it('refuses a type twice with 422, and an unknown type or a partial one with 400', async () => {
    const { call } = await setup();
    const put = (body: unknown) =>
      call('PUT', '/api/v1/me/notification-preferences', 'grace', body);

    const twice = await put({
      items: [
        { type: 'mentioned', inApp: true, email: true },
        { type: 'mentioned', inApp: false, email: true },
      ],
    });
    expect(twice.status).toBe(422);
    expect(await problemOf(twice)).toMatchObject({
      code: 'preferences_invalid',
      errors: [{ path: 'items.1.type', code: 'type_repeated' }],
    });
    for (const body of [
      { items: [] },
      { items: [{ type: 'digest', inApp: true, email: true }] },
      { items: [{ type: 'mentioned', inApp: true }] },
      { items: [{ type: 'mentioned', inApp: true, email: true, sms: true }] },
      {},
    ]) {
      expect((await put(body)).status).toBe(400);
    }
  });
});
