import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface NoteBody {
  id: string;
  applicationId: string;
  author: { userId: string; displayName: string } | null;
  body: string;
  via: string;
  createdAt: string;
}

/** Ada's project, with Grace in it, its page open, and Margaret's application to its one role. */
async function setup() {
  const testApp = createTestApp();
  const { app, projects } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async (response: Response, status: number) => {
    expect(response.status).toBe(status);
    return (await response.json()) as Record<string, unknown>;
  };
  const userId = async (name: string) =>
    (await json(await call('GET', '/api/v1/me', name), 200)).id as string;

  const { id: projectId } = (await json(
    await call('POST', '/api/v1/projects', 'ada', {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    }),
    201,
  )) as { id: string };
  await addMember(projects, projectId, await userId('grace'));
  const { id: roleId } = (await json(
    await call('POST', `/api/v1/projects/${projectId}/roles`, 'ada', {
      title: 'Runner',
      pay: { kind: 'credit' },
      videoRequired: false,
    }),
    201,
  )) as { id: string };
  const { url } = (await json(
    await call('POST', `/api/v1/projects/${projectId}/page/open`, 'ada'),
    200,
  )) as { url: string };
  const token = url.slice(`${TEST_WEB_ORIGIN}/p/`.length);
  const { id: applicationId } = (await json(
    await call('POST', `/api/v1/pages/${token}/applications`, 'margaret', { roleId }),
    201,
  )) as { id: string };
  const notes = `/api/v1/projects/${projectId}/applications/${applicationId}/notes`;
  return { ...testApp, call, json, userId, projectId, applicationId, notes };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('applicant note routes', () => {
  it('lets an owner add notes and read them newest first, a page at a time', async () => {
    const { call, json, userId, applicationId, notes, clock } = await setup();

    const first = (await json(
      await call('POST', notes, 'ada', { body: '  Quick to reply.  ' }),
      201,
    )) as unknown as NoteBody;
    clock.advance({ minutes: 1 });
    const second = (await json(
      await call('POST', notes, 'ada', { body: 'Ask about **night shoots**.' }),
      201,
    )) as unknown as NoteBody;

    expect(first).toEqual({
      id: expect.any(String) as string,
      applicationId,
      author: expect.objectContaining({ userId: await userId('ada') }) as unknown,
      body: 'Quick to reply.',
      via: 'web',
      createdAt: expect.any(String) as string,
    });
    expect(await json(await call('GET', notes, 'ada'), 200)).toEqual({
      items: [second, first],
      nextCursor: null,
    });
    const page = await json(await call('GET', `${notes}?limit=1`, 'ada'), 200);
    expect(page).toMatchObject({ items: [{ id: second.id }] });
    const next = await call(
      'GET',
      `${notes}?limit=1&cursor=${encodeURIComponent(page.nextCursor as string)}`,
      'ada',
    );
    expect(await json(next, 200)).toMatchObject({ items: [{ id: first.id }], nextCursor: null });
  });

  it('keeps notes from members, from the applicant and from strangers', async () => {
    const { call, notes } = await setup();
    await call('POST', notes, 'ada', { body: 'Strong reel.' });

    for (const [name, status, code] of [
      ['grace', 403, 'not_allowed'],
      ['margaret', 404, 'project_not_found'],
      ['linus', 404, 'project_not_found'],
    ] as const) {
      for (const response of [
        await call('GET', notes, name),
        await call('POST', notes, name, { body: 'Mine.' }),
      ]) {
        expect(response.status).toBe(status);
        expect((await problemOf(response)).code).toBe(code);
      }
    }
  });

  it('refuses a blank note, fields it does not know, and an application not in the project', async () => {
    const { call, projectId, notes } = await setup();

    const blank = await call('POST', notes, 'ada', { body: '  ' });
    expect(blank.status).toBe(422);
    expect(await problemOf(blank)).toMatchObject({
      code: 'note_invalid',
      errors: [{ path: 'body', code: 'body_empty' }],
    });
    const extra = await call('POST', notes, 'ada', { body: 'Hm.', pinned: true });
    expect(extra.status).toBe(400);
    const elsewhere = `/api/v1/projects/${projectId}/applications/${projectId}/notes`;
    const missing = await call('GET', elsewhere, 'ada');
    expect(missing.status).toBe(404);
    expect((await problemOf(missing)).code).toBe('application_not_found');
  });
});
