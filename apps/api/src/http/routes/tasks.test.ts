import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface TaskBody {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  kind: string;
  assigneeId: string | null;
  dueDate: string | null;
  status: string;
  blockedReason: string | null;
  priority: string;
  labels: string[];
  rank: string;
  deliverableKey: string | null;
  requiresReview: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

interface PageBody<T> {
  items: T[];
  nextCursor: string | null;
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
  const [ada, grace] = [await idOf('ada'), await idOf('grace')];
  await addMember(projects, projectId, grace);
  const tasks = `/api/v1/projects/${projectId}/tasks`;
  const create = async (name: string, body: unknown) => {
    const response = await call('POST', tasks, name, body);
    expect(response.status).toBe(201);
    return (await response.json()) as TaskBody;
  };
  return { ...testApp, call, create, projectId, tasks, ada, grace };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('task routes', () => {
  it('adds a task, with its version as the ETag, and reads it back', async () => {
    const { call, tasks, projectId, grace, clock } = await setup();

    const response = await call('POST', tasks, 'grace', {
      title: 'Cut the trailer',
      description: 'First pass.',
      assigneeId: grace,
      dueDate: '2026-03-01',
      priority: 'high',
      labels: ['Edit'],
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('etag')).toBe('"1"');
    const task = (await response.json()) as TaskBody;
    expect(task).toEqual({
      id: task.id,
      projectId,
      number: 1,
      ref: 'T-1',
      title: 'Cut the trailer',
      description: 'First pass.',
      kind: 'work',
      assigneeId: grace,
      dueDate: '2026-03-01',
      status: 'todo',
      blockedReason: null,
      doneAt: null,
      priority: 'high',
      labels: ['edit'],
      rank: 'i',
      deliverableKey: null,
      requiresReview: false,
      createdBy: grace,
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      version: 1,
    });

    const read = await call('GET', `${tasks}/${task.id}`, 'ada');
    expect(read.status).toBe(200);
    expect(read.headers.get('etag')).toBe('"1"');
    expect(await read.json()).toEqual(task);
  });

  it('refuses a task blocked without a reason (422) or done by hand when it needs review (409)', async () => {
    const { call, tasks, create } = await setup();

    const blocked = await call('POST', tasks, 'ada', { title: 'Venue', status: 'blocked' });
    expect(blocked.status).toBe(422);
    expect(await problemOf(blocked)).toMatchObject({
      code: 'task_invalid',
      errors: [{ path: 'blockedReason', code: 'blocked_reason_required' }],
    });

    const film = await create('ada', { title: 'Film', requiresReview: true });
    const done = await call('POST', `${tasks}/${film.id}/move`, 'ada', {
      status: 'done',
      afterId: null,
    });
    expect(done.status).toBe(409);
    expect(await problemOf(done)).toMatchObject({ code: 'review_required' });

    const toBlocked = await call('POST', `${tasks}/${film.id}/move`, 'ada', {
      status: 'blocked',
      afterId: null,
    });
    expect(toBlocked.status).toBe(422);
  });

  it('changes a task as of the version in If-Match, and refuses a stale one with 412', async () => {
    const { call, tasks, create } = await setup();
    const task = await create('grace', { title: 'Cut' });

    const changed = await call('PATCH', `${tasks}/${task.id}`, 'grace', { title: 'Cut it' }, '"1"');
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).toBe('"2"');
    expect(await changed.json()).toMatchObject({ title: 'Cut it', version: 2 });

    const stale = await call('PATCH', `${tasks}/${task.id}`, 'ada', { title: 'Again' }, '"1"');
    expect(stale.status).toBe(412);
    expect(await problemOf(stale)).toMatchObject({ code: 'stale_version' });

    const unversioned = await call('PATCH', `${tasks}/${task.id}`, 'ada', { title: 'Again' });
    expect(unversioned.status).toBe(400);
    const empty = await call('PATCH', `${tasks}/${task.id}`, 'ada', {}, '"2"');
    expect(empty.status).toBe(400);
    const status = await call('PATCH', `${tasks}/${task.id}`, 'ada', { status: 'done' }, '"2"');
    expect(status.status).toBe(400);
  });

  it('moves a task within and between columns', async () => {
    const { call, tasks, create } = await setup();
    const cut = await create('ada', { title: 'Cut' });
    const colour = await create('ada', { title: 'Colour' });

    const moved = await call('POST', `${tasks}/${colour.id}/move`, 'ada', {
      status: 'todo',
      afterId: null,
    });
    expect(moved.status).toBe(200);
    expect(moved.headers.get('etag')).toBe('"2"');
    const column = (await (
      await call('GET', `${tasks}?status=todo`, 'ada')
    ).json()) as PageBody<TaskBody>;
    expect(column.items.map(({ id }) => id)).toEqual([colour.id, cut.id]);

    const misplaced = await call('POST', `${tasks}/${cut.id}/move`, 'ada', {
      status: 'in_progress',
      afterId: colour.id,
    });
    expect(misplaced.status).toBe(422);
    expect(await problemOf(misplaced)).toMatchObject({
      errors: [{ path: 'afterId', code: 'position_invalid' }],
    });
  });

  it('lists the board with filters, a page at a time', async () => {
    const { call, tasks, create, grace } = await setup();
    const mine = await create('ada', { title: 'Cut', assigneeId: grace, labels: ['edit'] });
    const open = await create('ada', { title: 'Venue', kind: 'ops', dueDate: '2026-03-01' });

    const list = async (query: string) => {
      const response = await call('GET', `${tasks}${query}`, 'grace');
      expect(response.status).toBe(200);
      return (await response.json()) as PageBody<TaskBody>;
    };
    expect((await list('?assigneeId=none')).items.map(({ id }) => id)).toEqual([open.id]);
    expect((await list(`?assigneeId=${grace}`)).items.map(({ id }) => id)).toEqual([mine.id]);
    expect((await list('?kind=ops&dueBefore=2026-03-02')).items.map(({ id }) => id)).toEqual([
      open.id,
    ]);
    expect((await list('?label=EDIT')).items.map(({ id }) => id)).toEqual([mine.id]);
    const first = await list('?limit=1');
    expect(first.items.map(({ id }) => id)).toEqual([mine.id]);
    const second = await list(`?limit=1&cursor=${first.nextCursor}`);
    expect(second).toEqual({ items: [expect.objectContaining({ id: open.id })], nextCursor: null });

    for (const query of ['?assigneeId=grace', '?dueBefore=soon', '?status=archived']) {
      expect((await call('GET', `${tasks}${query}`, 'grace')).status).toBe(400);
    }
  });

  it('deletes a task', async () => {
    const { call, tasks, create } = await setup();
    const task = await create('grace', { title: 'Cut' });

    const refused = await call('DELETE', `${tasks}/${task.id}`, 'linus');
    expect(refused.status).toBe(404);
    const deleted = await call('DELETE', `${tasks}/${task.id}`, 'grace');
    expect(deleted.status).toBe(204);
    const gone = await call('GET', `${tasks}/${task.id}`, 'grace');
    expect(gone.status).toBe(404);
    expect(await problemOf(gone)).toMatchObject({ code: 'task_not_found' });
    expect((await call('GET', `${tasks}/not-an-id`, 'grace')).status).toBe(400);
  });

  it('lists my tasks across projects, and my lane in one', async () => {
    const { call, create, grace, projectId } = await setup();
    const due = await create('ada', { title: 'Cut', assigneeId: grace, dueDate: '2026-03-01' });
    const undated = await create('ada', { title: 'Venue', assigneeId: grace });
    await create('ada', { title: 'Poster' });

    const response = await call('GET', '/api/v1/me/tasks', 'grace');
    expect(response.status).toBe(200);
    const mine = (await response.json()) as PageBody<{ task: TaskBody; projectTitle: string }>;
    expect(mine.items.map(({ task, projectTitle }) => [task.id, projectTitle])).toEqual([
      [due.id, 'Spring launch'],
      [undated.id, 'Spring launch'],
    ]);
    expect((await call('GET', '/api/v1/me/tasks?status=done', 'grace')).status).toBe(200);
    expect((await call('GET', '/api/v1/me/tasks?projectId=spring', 'grace')).status).toBe(400);

    const lane = await call('GET', `/api/v1/projects/${projectId}/lanes/me`, 'grace');
    expect(lane.status).toBe(200);
    expect(await lane.json()).toEqual({
      tasks: [due, undated],
      moreTasks: false,
      agreement: null,
      deliverables: [],
    });
  });
});
