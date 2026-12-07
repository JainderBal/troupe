import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface ItemBody {
  id: string;
  projectId: string;
  taskId: string;
  text: string;
  done: boolean;
  doneBy: string | null;
  doneAt: string | null;
  assigneeId: string | null;
  rank: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

interface OpsBody {
  taskId: string;
  taskVersion: number;
  category: string | null;
  vendor: { name: string | null; email: string | null; phone: string | null; url: string | null };
  budgetNote: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  checklist: ItemBody[];
}

const DETAILS = {
  category: 'venue',
  vendor: {
    name: 'The Old Mill',
    email: 'Bookings@OldMill.example',
    url: 'https://oldmill.example',
  },
  budgetNote: 'Up to £800, shared through costs.',
};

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
  const grace = await idOf('grace');
  await addMember(projects, projectId, grace);
  const newTask = async (kind: string) => {
    const response = await call('POST', `/api/v1/projects/${projectId}/tasks`, 'grace', {
      title: 'Book the venue',
      kind,
    });
    expect(response.status).toBe(201);
    return `/api/v1/projects/${projectId}/tasks/${((await response.json()) as { id: string }).id}`;
  };
  const task = await newTask('ops');
  const add = async (text: string, extra: Record<string, unknown> = {}) => {
    const response = await call('POST', `${task}/checklist`, 'grace', { text, ...extra });
    expect(response.status).toBe(201);
    return (await response.json()) as ItemBody;
  };
  return { ...testApp, call, newTask, add, projectId, task, grace };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('ops routes', () => {
  it("shows an ops task's details and checklist to members, with the task's version", async () => {
    const { call, task } = await setup();

    const response = await call('GET', `${task}/ops`, 'ada');
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"1"');
    expect(await response.json()).toEqual({
      taskId: task.split('/').at(-1),
      taskVersion: 1,
      category: null,
      vendor: null,
      budgetNote: null,
      updatedBy: null,
      updatedAt: null,
      checklist: [],
    });
    const stranger = await call('GET', `${task}/ops`, 'linus');
    expect(stranger.status).toBe(404);
  });

  it("sets the details against the task's version, and refuses a stale one with 412", async () => {
    const { call, task, grace, clock } = await setup();

    const response = await call('PUT', `${task}/ops`, 'grace', DETAILS, '"1"');
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"2"');
    expect(await response.json()).toMatchObject({
      taskVersion: 2,
      category: 'venue',
      vendor: {
        name: 'The Old Mill',
        email: 'bookings@oldmill.example',
        phone: null,
        url: 'https://oldmill.example/',
      },
      budgetNote: 'Up to £800, shared through costs.',
      updatedBy: grace,
      updatedAt: clock.now().toISOString(),
    });
    expect((await call('GET', task, 'grace')).headers.get('etag')).toBe('"2"');

    const stale = await call('PUT', `${task}/ops`, 'ada', DETAILS, '"1"');
    expect(stale.status).toBe(412);
    expect(await problemOf(stale)).toMatchObject({ code: 'stale_version' });
    expect((await call('PUT', `${task}/ops`, 'ada', DETAILS)).status).toBe(400);
    const partial = await call('PUT', `${task}/ops`, 'ada', { category: 'venue' }, '"2"');
    expect(partial.status).toBe(400);
    const unknown = await call('PUT', `${task}/ops`, 'ada', { ...DETAILS, cost: 800 }, '"2"');
    expect(unknown.status).toBe(400);

    const invalid = await call(
      'PUT',
      `${task}/ops`,
      'ada',
      { ...DETAILS, vendor: { phone: 'ring the desk', url: 'javascript:alert(1)' } },
      '"2"',
    );
    expect(invalid.status).toBe(422);
    expect(await problemOf(invalid)).toMatchObject({
      code: 'ops_invalid',
      errors: [
        { path: 'vendor.phone', code: 'phone_invalid' },
        { path: 'vendor.url', code: 'url_not_https' },
      ],
    });
  });

  it('refuses ops details and checklists on a work task with 409', async () => {
    const { call, newTask } = await setup();
    const work = await newTask('work');

    for (const [method, path, body, ifMatch] of [
      ['GET', `${work}/ops`, undefined, undefined],
      ['PUT', `${work}/ops`, DETAILS, '"1"'],
      ['POST', `${work}/checklist`, { text: 'Rough cut' }, undefined],
    ] as const) {
      const response = await call(method, path, 'grace', body, ifMatch);
      expect(response.status).toBe(409);
      expect(await problemOf(response)).toMatchObject({ code: 'task_not_ops' });
    }
  });

  it('adds, checks off, changes, moves and deletes checklist items', async () => {
    const { call, add, task, grace, clock } = await setup();
    const venues = await add('Call three venues');
    const sign = await add('Sign the contract', { assigneeId: grace });
    expect(venues).toMatchObject({ text: 'Call three venues', done: false, rank: 'i', version: 1 });
    expect(sign).toMatchObject({ assigneeId: grace, rank: 'j' });

    const item = (id: string) => `${task}/checklist/${id}`;
    const checked = await call('PATCH', item(sign.id), 'grace', { done: true }, '"1"');
    expect(checked.status).toBe(200);
    expect(checked.headers.get('etag')).toBe('"2"');
    expect(await checked.json()).toMatchObject({
      done: true,
      doneBy: grace,
      doneAt: clock.now().toISOString(),
    });
    const stale = await call('PATCH', item(sign.id), 'ada', { text: 'Sign it' }, '"1"');
    expect(stale.status).toBe(412);
    expect((await call('PATCH', item(sign.id), 'ada', {}, '"2"')).status).toBe(400);
    expect((await call('PATCH', item(sign.id), 'ada', { text: 'Sign it' })).status).toBe(400);

    const moved = await call('POST', `${item(sign.id)}/move`, 'ada', { afterId: null });
    expect(moved.status).toBe(200);
    expect(moved.headers.get('etag')).toBe('"3"');
    const misplaced = await call('POST', `${item(venues.id)}/move`, 'ada', {
      afterId: venues.id,
    });
    expect(misplaced.status).toBe(422);
    expect(await problemOf(misplaced)).toMatchObject({
      errors: [{ path: 'afterId', code: 'position_invalid' }],
    });
    const listed = (await (await call('GET', `${task}/ops`, 'ada')).json()) as OpsBody;
    expect(listed.checklist.map(({ text }) => text)).toEqual([
      'Sign the contract',
      'Call three venues',
    ]);

    expect((await call('DELETE', item(venues.id), 'grace')).status).toBe(204);
    const gone = await call('DELETE', item(venues.id), 'grace');
    expect(gone.status).toBe(404);
    expect(await problemOf(gone)).toMatchObject({ code: 'checklist_item_not_found' });
    expect((await call('DELETE', `${task}/checklist/not-an-id`, 'grace')).status).toBe(400);
  });

  it("keeps a vendor's contact out of the activity feed", async () => {
    const { call, task, projectId, projects } = await setup();
    expect((await call('PUT', `${task}/ops`, 'grace', DETAILS, '"1"')).status).toBe(200);

    await projects.relayActivity();
    const feed = await call('GET', `/api/v1/projects/${projectId}/activity?type=task`, 'ada');
    const body = (await feed.json()) as { items: { type: string; data: unknown }[] };
    expect(body.items.map(({ type }) => type)).toEqual(['task.ops_changed', 'task.created']);
    expect(body.items[0]?.data).toEqual({
      taskId: task.split('/').at(-1),
      title: 'Book the venue',
      category: 'venue',
      fields: ['category', 'vendor', 'budgetNote'],
    });
    expect(JSON.stringify(body)).not.toMatch(/mill|£800/i);
  });
});
