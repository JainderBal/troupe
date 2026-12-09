import { describe, expect, it } from 'vitest';
import type { HttpSettings } from '../types.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

function setup(settings: Partial<HttpSettings> = {}) {
  const { app, projects, identity, clock } = createTestApp({ settings });
  const get = (path: string, name = 'ada') => app.request(path, { headers: signedInAs(name) });
  const idOf = async (name: string) =>
    ((await (await get('/api/v1/me', name)).json()) as { id: string }).id;
  /** A project `owner` makes, with the others in it: they share it until one of them leaves. */
  const share = async (owner: string, ...others: string[]) => {
    const created = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { ...signedInAs(owner), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Shared' }),
    });
    expect(created.status).toBe(201);
    const { id: projectId } = (await created.json()) as { id: string };
    for (const name of others) await addMember(projects, projectId, await idOf(name));
    return projectId;
  };
  const leave = async (projectId: string, name: string) => {
    const left = await app.request(`/api/v1/projects/${projectId}/leave`, {
      method: 'POST',
      headers: signedInAs(name),
    });
    expect(left.status).toBe(204);
  };
  /** Signs `name` in and gives them a profile. */
  const creator = async (name: string, profile: Record<string, unknown>) => {
    const response = await app.request('/api/v1/me/profile', {
      method: 'PATCH',
      headers: { ...signedInAs(name), 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify(profile),
    });
    expect(response.status).toBe(200);
  };
  /** Deletes `name`'s account, as Clerk's webhook does. */
  const deleteAccount = (name: string) =>
    identity.unitOfWork.run(() =>
      identity.users.anonymize(`dev_${name}`, {
        id: '00000000-0000-7000-8000-0000000000ff',
        timezone: 'UTC',
        at: clock.now(),
      }),
    );
  return { app, get, creator, share, leave, deleteAccount };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('GET /api/v1/handles/{handle}/availability', () => {
  it('says whether the signed-in user could take a handle', async () => {
    const { get, creator } = setup();
    await creator('ada', { handle: 'ada' });

    expect(await (await get('/api/v1/handles/Grace/availability', 'grace')).json()).toEqual({
      handle: 'grace',
      available: true,
      reason: 'available',
      detail: null,
    });
    expect(await (await get('/api/v1/handles/ada/availability', 'grace')).json()).toMatchObject({
      available: false,
      reason: 'taken',
    });
    expect(await (await get('/api/v1/handles/ada/availability', 'ada')).json()).toMatchObject({
      available: true,
      reason: 'yours',
    });
    expect(await (await get('/api/v1/handles/support/availability')).json()).toMatchObject({
      available: false,
      reason: 'reserved',
    });
    expect(await (await get('/api/v1/handles/a..b/availability')).json()).toMatchObject({
      available: false,
      reason: 'invalid',
      detail: 'A handle cannot have two dots in a row.',
    });
  });
});

describe('GET /api/v1/creators/{handle}', () => {
  it("returns a co-member's public profile, without their email", async () => {
    const { get, creator, share } = setup();
    await creator('ada', {
      handle: 'ada.l',
      displayName: 'Ada Lovelace',
      bio: 'Engines.',
      niches: ['math'],
      timezone: 'Europe/London',
    });
    await share('ada', 'grace');

    const response = await get('/api/v1/creators/@Ada.L', 'grace');

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      id: expect.any(String) as string,
      handle: 'ada.l',
      displayName: 'Ada Lovelace',
      avatarUrl: null,
      bio: 'Engines.',
      niches: ['math'],
      socialLinks: [],
      timezone: 'Europe/London',
    });
    expect(JSON.stringify(body)).not.toContain('@dev.troupe.localhost');
  });

  it('answers 404 for a handle nobody holds', async () => {
    const { get } = setup();
    const response = await get('/api/v1/creators/nobody');
    expect(response.status).toBe(404);
    expect((await problemOf(response)).code).toBe('creator_not_found');
  });

  it('shows you your own profile, and hides everyone you share no project with', async () => {
    const { get, creator } = setup();
    await creator('ada', { handle: 'ada' });
    await creator('grace', { handle: 'grace', bio: 'Compilers.' });

    expect((await get('/api/v1/creators/ada')).status).toBe(200);
    const hidden = await get('/api/v1/creators/grace');
    const nobody = await get('/api/v1/creators/nobody');
    expect(hidden.status).toBe(404);
    // A hidden profile answers exactly as a handle nobody holds.
    const withoutRequestId = ({ requestId: _requestId, ...problem }: Problem) => problem;
    expect(withoutRequestId(await problemOf(hidden))).toEqual(
      withoutRequestId(await problemOf(nobody)),
    );
  });

  it('stops showing a profile once the only project you shared ends for either of you', async () => {
    const { get, creator, share, leave } = setup();
    for (const name of ['ada', 'grace', 'alan']) await creator(name, { handle: name });
    const first = await share('ada', 'grace');
    // Alan owns the second, so Ada can leave it: a project's last owner cannot.
    const second = await share('alan', 'ada');
    expect((await get('/api/v1/creators/grace')).status).toBe(200);
    expect((await get('/api/v1/creators/ada', 'alan')).status).toBe(200);

    await leave(first, 'grace');
    await leave(second, 'ada');

    expect((await get('/api/v1/creators/grace')).status).toBe(404);
    expect((await get('/api/v1/creators/ada', 'grace')).status).toBe(404);
    expect((await get('/api/v1/creators/ada', 'alan')).status).toBe(404);
  });
});

describe('GET /api/v1/handles/{handle}/lookup', () => {
  it('returns only the handle and display name of whoever holds exactly that handle', async () => {
    const { get, creator } = setup();
    await creator('grace', {
      handle: 'grace.h',
      displayName: 'Grace Hopper',
      bio: 'Compilers.',
      niches: ['code'],
    });

    const response = await get('/api/v1/handles/@Grace.H/lookup');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ handle: 'grace.h', displayName: 'Grace Hopper' });
  });

  it("answers 404 for a near miss, a handle nobody holds and a deleted person's", async () => {
    const { get, creator, deleteAccount } = setup();
    await creator('grace', { handle: 'grace.h' });

    for (const handle of ['grace', 'nobody']) {
      const response = await get(`/api/v1/handles/${handle}/lookup`);
      expect(response.status).toBe(404);
      expect((await problemOf(response)).code).toBe('creator_not_found');
    }
    await deleteAccount('grace');
    expect((await get('/api/v1/handles/grace.h/lookup')).status).toBe(404);
  });
});

describe('GET /api/v1/creators', () => {
  it('finds creators by handle or name, with public fields only', async () => {
    const { get, creator, share } = setup();
    await creator('ada', { handle: 'ada', displayName: 'Ada Lovelace' });
    await creator('grace', { handle: 'grace', displayName: 'Grace Hopper' });
    await creator('linus', { handle: 'linus', displayName: 'Linus' });
    await share('ada', 'grace', 'linus');

    const response = await get('/api/v1/creators?query=hopper&limit=10');

    expect(response.status).toBe(200);
    const page = (await response.json()) as { items: Record<string, unknown>[] };
    expect(page).toEqual({
      items: [
        {
          id: expect.any(String) as string,
          handle: 'grace',
          displayName: 'Grace Hopper',
          avatarUrl: null,
          niches: [],
        },
      ],
      nextCursor: null,
    });
    expect(JSON.stringify(page)).not.toContain('@dev.troupe.localhost');
  });

  it('pages through results with the cursor it hands out', async () => {
    const { get, creator, share } = setup();
    for (const name of ['ada', 'adam', 'adalyn']) await creator(name, { handle: name });
    await share('ada', 'adam', 'adalyn');

    const first = (await (await get('/api/v1/creators?query=ada&limit=2')).json()) as {
      items: { handle: string }[];
      nextCursor: string;
    };
    expect(first.items.map((item) => item.handle)).toEqual(['ada', 'adalyn']);
    const next = await get(`/api/v1/creators?query=ada&limit=2&cursor=${first.nextCursor}`);
    expect(await next.json()).toEqual({
      items: [expect.objectContaining({ handle: 'adam' })],
      nextCursor: null,
    });
  });

  it('finds only people who share a current project with the searcher', async () => {
    const { get, creator, share, leave } = setup();
    for (const name of ['ada', 'grace', 'linus']) await creator(name, { handle: name });
    const projectId = await share('ada', 'grace');
    const handles = async (query: string, name = 'ada') => {
      const response = await get(`/api/v1/creators?query=${query}`, name);
      expect(response.status).toBe(200);
      return ((await response.json()) as { items: { handle: string }[] }).items.map(
        (item) => item.handle,
      );
    };

    expect(await handles('grace')).toEqual(['grace']);
    expect(await handles('linus')).toEqual([]);
    expect(await handles('ada', 'linus')).toEqual([]);
    expect(await handles('linus', 'linus')).toEqual(['linus']);

    await leave(projectId, 'grace');
    expect(await handles('grace')).toEqual([]);
  });

  it('answers 400 without a query, and 422 for one that is too short', async () => {
    const { get } = setup();
    expect((await get('/api/v1/creators')).status).toBe(400);
    const short = await get('/api/v1/creators?query=a');
    expect(short.status).toBe(422);
    expect((await problemOf(short)).code).toBe('search_query_invalid');
  });

  it('limits lookups per signed-in user, across search, profiles and both handle routes', async () => {
    const { get } = setup({ lookupRateLimit: { limit: 3, windowMs: 60_000 } });

    const first = await get('/api/v1/creators?query=ada');
    expect(first.headers.get('ratelimit-limit')).toBe('3');
    expect((await get('/api/v1/handles/ada/availability')).status).toBe(200);
    expect((await get('/api/v1/handles/grace/lookup')).status).toBe(404);
    const limited = await get('/api/v1/creators/ada');

    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect((await problemOf(limited)).code).toBe('rate_limited');
    expect((await get('/api/v1/creators?query=ada', 'grace')).status).toBe(200);
  });
});
