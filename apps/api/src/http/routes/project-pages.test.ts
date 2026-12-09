import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface PageBody {
  status: string;
  url: string | null;
  openedAt: string | null;
  closedAt: string | null;
}

function setup() {
  const testApp = createTestApp();
  const { app, clock } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, version?: string) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(version === undefined ? {} : { 'If-Match': version }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** A project `name` owns, with these fields; its page's routes. */
  const create = async (name: string, fields: Record<string, unknown>) => {
    const response = await call('POST', '/api/v1/projects', name, {
      title: 'Spring launch',
      ...fields,
    });
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    return { id, page: `/api/v1/projects/${id}/page` };
  };
  /** Puts `name` in the project as a member. */
  const join = async (projectId: string, name: string) => {
    const me = (await (await call('GET', '/api/v1/me', name)).json()) as { id: string };
    await addMember(testApp.projects, projectId, me.id);
  };
  return { call, clock, create, join };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

/** The token at the end of a page link on the web app. */
function tokenOf(url: string | null): string {
  const prefix = `${TEST_WEB_ORIGIN}/p/`;
  expect(url?.startsWith(prefix)).toBe(true);
  const token = (url ?? '').slice(prefix.length);
  expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
  return token;
}

describe('GET /api/v1/projects/{projectId}/page/visits', () => {
  it("gives owners the page's visits, and refuses members", async () => {
    const { call, create, join } = setup();
    const { id, page } = await create('ada', { description: 'Two channels, one film.' });
    await join(id, 'grace');

    const response = await call('GET', `${page}/visits`, 'ada');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ from: '2025-11-04', to: '2026-02-01', items: [] });

    const refused = await call('GET', `${page}/visits`, 'grace');
    expect(refused.status).toBe(403);
    expect(await problemOf(refused)).toMatchObject({
      code: 'not_allowed',
      details: { action: 'page.read' },
    });
  });
});

describe('the project page routes', () => {
  it('open the page once it has a description, then close, reopen and rotate it', async () => {
    const { call, clock, create } = setup();
    const { id, page } = await create('ada', { plan: 'All of it, in private.' });

    const draft = await call('GET', page, 'ada');
    expect(draft.status).toBe(200);
    expect(await draft.json()).toEqual({
      status: 'draft',
      url: null,
      openedAt: null,
      closedAt: null,
    });

    const early = await call('POST', `${page}/open`, 'ada');
    expect(early.status).toBe(422);
    expect(await problemOf(early)).toMatchObject({
      code: 'page_needs_description',
      errors: [expect.objectContaining({ path: 'description', code: 'page_needs_description' })],
    });

    const described = await call(
      'PATCH',
      `/api/v1/projects/${id}`,
      'ada',
      { description: 'Two channels, one film.' },
      '"1"',
    );
    expect(described.status).toBe(200);
    clock.advance({ minutes: 5 });

    const opened = await call('POST', `${page}/open`, 'ada');
    expect(opened.status).toBe(200);
    const open = (await opened.json()) as PageBody;
    const token = tokenOf(open.url);
    expect(open).toEqual({
      status: 'open',
      url: `${TEST_WEB_ORIGIN}/p/${token}`,
      openedAt: '2026-02-01T10:05:00.000Z',
      closedAt: null,
    });
    expect(await (await call('GET', page, 'ada')).json()).toEqual(open);

    clock.advance({ minutes: 5 });
    const closed = await call('POST', `${page}/close`, 'ada');
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({
      ...open,
      status: 'closed',
      closedAt: '2026-02-01T10:10:00.000Z',
    });

    clock.advance({ minutes: 5 });
    const reopened = await call('POST', `${page}/open`, 'ada');
    expect(await reopened.json()).toEqual({ ...open, openedAt: '2026-02-01T10:15:00.000Z' });

    const rotated = await call('POST', `${page}/rotate`, 'ada');
    expect(rotated.status).toBe(200);
    const fresh = (await rotated.json()) as PageBody;
    expect(tokenOf(fresh.url)).not.toBe(token);
    expect(fresh).toEqual({ ...open, url: fresh.url, openedAt: '2026-02-01T10:15:00.000Z' });

    // The page is not one of the project's fields: its version stays where the PATCH left it.
    const project = await call('GET', `/api/v1/projects/${id}`, 'ada');
    expect(project.headers.get('etag')).toBe('"2"');
  });

  it.each(['close', 'rotate'])('answers 409 to %s a page never opened', async (action) => {
    const { call, create } = setup();
    const { page } = await create('ada', { description: 'Two channels, one film.' });

    const response = await call('POST', `${page}/${action}`, 'ada');

    expect(response.status).toBe(409);
    expect((await problemOf(response)).code).toBe('page_not_opened');
  });

  it('is for owners: a member gets 403 naming the action, a stranger 404', async () => {
    const { call, create, join } = setup();
    const { id, page } = await create('ada', { description: 'Two channels, one film.' });
    await join(id, 'grace');

    for (const [method, path, action] of [
      ['GET', page, 'page.read'],
      ['POST', `${page}/open`, 'page.open'],
      ['POST', `${page}/close`, 'page.close'],
      ['POST', `${page}/rotate`, 'page.close'],
    ] as const) {
      const asMember = await call(method, path, 'grace');
      expect(asMember.status, path).toBe(403);
      expect(await problemOf(asMember)).toMatchObject({ code: 'not_allowed', details: { action } });
      const asStranger = await call(method, path, 'linus');
      expect(asStranger.status, path).toBe(404);
    }
  });

  it('keeps the link from members, who see the plan, and from everyone else', async () => {
    const { call, create, join } = setup();
    const { id, page } = await create('ada', {
      description: 'Two channels, one film.',
      plan: 'The twist: both channels are the same person.',
    });
    await join(id, 'grace');
    const { url } = (await (await call('POST', `${page}/open`, 'ada')).json()) as PageBody;
    const token = tokenOf(url);

    const asMember = await call('GET', `/api/v1/projects/${id}`, 'grace');
    const body = await asMember.text();
    expect(JSON.parse(body)).toMatchObject({
      description: 'Two channels, one film.',
      plan: 'The twist: both channels are the same person.',
    });
    expect(body).not.toContain(token);

    const asStranger = await call('GET', `/api/v1/projects/${id}`, 'linus');
    expect(asStranger.status).toBe(404);
    expect(await asStranger.text()).not.toContain('The twist');
  });
});
