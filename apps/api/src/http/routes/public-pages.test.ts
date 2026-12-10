import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { HttpSettings } from '../types.js';
import type { Problem } from '../problem.js';

/** What every answer from a public page carries, whatever its status. */
const PAGE_HEADERS = {
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

interface ViewOptions {
  readonly address?: string;
  readonly userAgent?: string;
  /** Signed in as this development user; signed out when left out. */
  readonly name?: string;
}

function setup(settings: Partial<HttpSettings> = {}) {
  const testApp = createTestApp({ settings });
  const { app } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** Opens a public page, as one visitor. */
  const view = (path: string, options: ViewOptions = {}) =>
    app.request(path, {
      headers: {
        'X-Forwarded-For': options.address ?? '203.0.113.7',
        'User-Agent': options.userAgent ?? 'Mozilla/5.0 (Macintosh)',
        ...(options.name === undefined ? {} : signedInAs(options.name)),
      },
    });
  const userId = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  /** A project Ada owns, with its page open: its id, its page's token and the page's path. */
  const openPage = async () => {
    const created = await call('POST', '/api/v1/projects', 'ada', {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=pitch',
      plan: 'Scenes, dates and who shoots what.',
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const opened = await call('POST', `/api/v1/projects/${id}/page/open`, 'ada');
    expect(opened.status).toBe(200);
    const token = tokenOf(((await opened.json()) as { url: string | null }).url);
    return { id, token, path: `/api/v1/public/pages/${token}` };
  };
  return { ...testApp, call, view, userId, openPage };
}

/** The token at the end of a page link on the web app. */
function tokenOf(url: string | null): string {
  const prefix = `${TEST_WEB_ORIGIN}/p/`;
  expect(url?.startsWith(prefix)).toBe(true);
  return (url ?? '').slice(prefix.length);
}

function pageHeaders(response: Response): Record<string, string | null> {
  return Object.fromEntries(
    Object.keys(PAGE_HEADERS).map((name) => [name, response.headers.get(name)]),
  );
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('GET /api/v1/public/pages/{token}', () => {
  it('serves an open page to anyone with the link, signed out, with nothing from inside', async () => {
    const { call, view, userId, openPage, projects } = setup();
    const { id, path } = await openPage();
    await addMember(projects, id, await userId('grace'));
    await addMember(projects, id, await userId('linus'));
    const shown = await call('PATCH', `/api/v1/projects/${id}/members/me`, 'grace', {
      showOnPage: true,
    });
    expect(shown.status).toBe(200);
    const role = await call('POST', `/api/v1/projects/${id}/roles`, 'ada', {
      title: 'Editor',
      pay: { kind: 'share', bps: 1_500 },
      questions: ['What have you cut before?'],
    });
    const { id: roleId } = (await role.json()) as { id: string };

    const response = await view(path);

    expect(response.status).toBe(200);
    expect(pageHeaders(response)).toEqual(PAGE_HEADERS);
    const body: unknown = await response.json();
    expect(body).toEqual({
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=pitch',
      owners: [{ displayName: 'ada', avatarUrl: null }],
      members: [{ displayName: 'grace', avatarUrl: null }],
      roles: [
        {
          id: roleId,
          title: 'Editor',
          description: null,
          pay: { kind: 'share', bps: 1_500 },
          slots: 1,
          slotsLeft: 1,
          adultsOnly: true,
          inPerson: false,
          location: null,
          questions: ['What have you cut before?'],
          videoRequired: true,
        },
      ],
      campaign: null,
      offers: [],
    });
    // Neither the plan nor the project's id: the page is all anyone with the link learns.
    expect(JSON.stringify(body)).not.toContain('Scenes, dates');
    expect(JSON.stringify(body)).not.toContain(id);
  });

  it('answers a closed page, a rotated link and a link that never was one with one 404', async () => {
    const { call, view, openPage } = setup();
    const { id, path } = await openPage();
    await call('POST', `/api/v1/projects/${id}/page/close`, 'ada');
    const closed = await view(path);
    await call('POST', `/api/v1/projects/${id}/page/open`, 'ada');
    await call('POST', `/api/v1/projects/${id}/page/rotate`, 'ada');
    const rotated = await view(path);

    const answers = [
      closed,
      rotated,
      await view(`/api/v1/public/pages/${'x'.repeat(22)}`),
      await view('/api/v1/public/pages/short'),
      await view('/api/v1/public/pages/not%20a%20token%2Fat%20all'),
    ];

    for (const response of answers) {
      expect(response.status).toBe(404);
      expect(pageHeaders(response)).toEqual(PAGE_HEADERS);
      expect(await problemOf(response)).toMatchObject({
        code: 'page_not_found',
        detail: 'Page not found.',
      });
    }
  });

  it('counts each visitor once an hour, through the link of the member who brought them', async () => {
    const { call, view, userId, openPage, projects } = setup();
    const { id, path } = await openPage();
    const grace = await addMember(projects, id, await userId('grace'));

    await view(`${path}?ref=${grace.refCode}`, { address: '203.0.113.1' });
    // The same visitor again within the hour.
    await view(`${path}?ref=${grace.refCode}`, { address: '203.0.113.1' });
    // Given twice, the first ref counts.
    await view(`${path}?ref=${grace.refCode}&ref=ZZZZZZZZ`, { address: '203.0.113.2' });
    await view(`${path}?ref=ZZZZZZZZ&ref=${grace.refCode}`, { address: '203.0.113.3' });
    await view(`${path}?ref=nobody`, { address: '203.0.113.4' });
    // A member looking at their own page isn't a visit; someone else signed in is.
    await view(path, { address: '203.0.113.5', name: 'grace' });
    await view(path, { address: '203.0.113.6', name: 'linus' });

    const response = await call('GET', `/api/v1/projects/${id}/page/visits`, 'ada');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      from: '2025-11-04',
      to: '2026-02-01',
      items: [
        { day: '2026-02-01', memberId: null, visits: 3 },
        { day: '2026-02-01', memberId: grace.id, visits: 2 },
      ],
    });
  });

  it('limits how often one address opens pages, with the same headers on the 429', async () => {
    const { view, openPage } = setup({ pageRateLimit: { limit: 2, windowMs: 60_000 } });
    const { path } = await openPage();

    expect((await view(path)).status).toBe(200);
    // Trying links counts too.
    expect((await view(`/api/v1/public/pages/${'x'.repeat(22)}`)).status).toBe(404);
    const limited = await view(path);

    expect(limited.status).toBe(429);
    expect(pageHeaders(limited)).toEqual(PAGE_HEADERS);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect((await problemOf(limited)).code).toBe('rate_limited');
    // Signing in doesn't get round it, and another address has its own count.
    expect((await view(path, { name: 'linus' })).status).toBe(429);
    expect((await view(path, { address: '198.51.100.9' })).status).toBe(200);
  });

  it("never writes a page's token to the log", async () => {
    const { view, openPage, logger } = setup();
    const { token, path } = await openPage();

    await view(path);
    await view(`${path}?ref=ZZZZZZZZ`);

    expect(JSON.stringify(logger.entries)).not.toContain(token);
    const paths = logger.entries
      .filter(({ message }) => message === 'request')
      .map(({ fields }) => fields.path);
    expect(paths).toContain('/api/v1/public/pages/:token');
  });
});
