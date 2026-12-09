import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

async function setup() {
  const { app, projects, clock } = createTestApp();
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
  const grace = await idOf('grace');
  await addMember(projects, projectId, grace);
  const task = await call('POST', `/api/v1/projects/${projectId}/tasks`, 'ada', {
    title: 'Cut the trailer',
  });
  const { id: taskId } = (await task.json()) as { id: string };
  return {
    call,
    clock,
    projects,
    projectId,
    taskId,
    grace,
    notes: `/api/v1/projects/${projectId}/tasks/${taskId}/notes`,
  };
}

async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('note routes', () => {
  it('add notes to a task and list them, newest first, for every member', async () => {
    const { call, clock, projects, projectId, taskId, grace, notes } = await setup();
    const added = await call('POST', notes, 'grace', { body: 'Music is in the shared folder.' });
    expect(added.status).toBe(201);
    const note = (await added.json()) as { id: string };
    expect(note).toEqual({
      id: expect.any(String) as string,
      projectId,
      taskId,
      author: { userId: grace, displayName: 'grace', handle: null, avatarUrl: null },
      body: 'Music is in the shared folder.',
      via: 'web',
      createdAt: '2026-02-01T10:00:00.000Z',
    });
    clock.advance({ minutes: 1 });
    // What Grace's Claude Code leaves shows as such.
    await projects.notes.add({ userId: grace, via: 'claude_code' }, projectId, taskId, {
      body: 'Exported at 4K.',
    });

    const listed = await call('GET', `${notes}?limit=1`, 'ada');
    expect(listed.status).toBe(200);
    const page = (await listed.json()) as {
      items: { body: string; via: string }[];
      nextCursor: string | null;
    };
    expect(page.items.map(({ body, via }) => [body, via])).toEqual([
      ['Exported at 4K.', 'claude_code'],
    ]);
    const next = await call('GET', `${notes}?limit=1&cursor=${page.nextCursor!}`, 'ada');
    expect(((await next.json()) as { items: { id: string }[] }).items).toEqual([
      expect.objectContaining({ id: note.id }),
    ]);
  });

  it('answer with problems for notes that cannot be kept', async () => {
    const { call, projectId, notes } = await setup();
    expect((await problemOf(await call('POST', notes, 'ada', {}), 400)).code).toBe(
      'invalid_request',
    );
    // Notes over MAX_NOTE_LENGTH are the service's to refuse: the test app takes small bodies.
    expect(await problemOf(await call('POST', notes, 'ada', { body: ' \n ' }), 422)).toMatchObject({
      code: 'note_invalid',
      errors: [{ path: 'body', code: 'body_empty' }],
    });
    const missing = `/api/v1/projects/${projectId}/tasks/00000000-0000-7000-8000-0000000000ff/notes`;
    expect((await problemOf(await call('GET', missing, 'ada'), 404)).code).toBe('task_not_found');
    expect((await problemOf(await call('GET', notes, 'linus'), 404)).code).toBe(
      'project_not_found',
    );
  });
});
