import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import type { Problem } from '../problem.js';

function setup() {
  const { app } = createTestApp();
  const send = (method: string, path: string, name: string, body: unknown, version = '"1"') =>
    app.request(path, {
      method,
      headers: { ...signedInAs(name), 'Content-Type': 'application/json', 'If-Match': version },
      body: JSON.stringify(body),
    });
  return {
    app,
    me: (name: string) => app.request('/api/v1/me', { headers: signedInAs(name) }),
    patch: (name: string, body: unknown, version?: string) =>
      send('PATCH', '/api/v1/me/profile', name, body, version),
    putLinks: (name: string, body: unknown, version?: string) =>
      send('PUT', '/api/v1/me/social-links', name, body, version),
  };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('PATCH /api/v1/me/profile', () => {
  it('changes the profile and answers with the new version as the ETag', async () => {
    const { patch, me } = setup();

    const response = await patch('ada', {
      displayName: 'Ada L.',
      handle: '@Ada.L',
      bio: 'Engines and short films.',
      niches: ['Math'],
      timezone: 'Europe/London',
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"2"');
    const body = await response.json();
    expect(body).toMatchObject({
      displayName: 'Ada L.',
      handle: 'ada.l',
      bio: 'Engines and short films.',
      niches: ['math'],
      timezone: 'Europe/London',
      version: 2,
    });
    expect(await (await me('ada')).json()).toEqual(body);
  });

  it('refuses a stale If-Match with 412, and a missing one with 400', async () => {
    const { app, patch } = setup();
    expect((await patch('ada', { bio: 'One.' })).status).toBe(200);

    const stale = await patch('ada', { bio: 'Two.' });
    expect(stale.status).toBe(412);
    expect(await problemOf(stale)).toMatchObject({
      code: 'stale_version',
      details: { currentVersion: 2 },
    });

    const unversioned = await app.request('/api/v1/me/profile', {
      method: 'PATCH',
      headers: { ...signedInAs('ada'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ bio: 'Three.' }),
    });
    expect(unversioned.status).toBe(400);
  });

  it('answers 409 for a handle someone else holds', async () => {
    const { patch } = setup();
    expect((await patch('ada', { handle: 'ada' })).status).toBe(200);

    const response = await patch('grace', { handle: 'ADA' });

    expect(response.status).toBe(409);
    expect(await problemOf(response)).toMatchObject({
      code: 'handle_taken',
      details: { handle: 'ada' },
    });
  });

  it('answers 422 with field errors for broken rules: a reserved handle, an unknown time zone', async () => {
    const { patch } = setup();

    const response = await patch('ada', { handle: 'admin', timezone: 'Europe/Lndon' });

    expect(response.status).toBe(422);
    const problem = await problemOf(response);
    expect(problem.code).toBe('profile_invalid');
    expect(problem.errors).toEqual([
      expect.objectContaining({ path: 'handle', code: 'handle_reserved' }),
      expect.objectContaining({ path: 'timezone', code: 'timezone_unknown' }),
    ]);
  });

  it('answers 400 to a body that is empty, has unknown fields, or the wrong types', async () => {
    const { patch } = setup();
    for (const body of [{}, { displayname: 'typo' }, { niches: 'math' }, { bio: 42 }]) {
      const response = await patch('ada', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await problemOf(response)).code).toBe('invalid_request');
    }
  });
});

describe('PUT /api/v1/me/social-links', () => {
  it('replaces the links, in order', async () => {
    const { putLinks, me } = setup();
    const links = [
      { platform: 'youtube', url: 'https://www.youtube.com/@ada' },
      { platform: 'website', url: 'https://ada.example.com/' },
    ];

    const response = await putLinks('ada', { links });

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"2"');
    expect(await response.json()).toMatchObject({ socialLinks: links, version: 2 });
    expect(await (await me('ada')).json()).toMatchObject({ socialLinks: links });
  });

  it('answers 422 for a link that is not https, with the field it is in', async () => {
    const { putLinks } = setup();

    const response = await putLinks('ada', {
      links: [
        { platform: 'x', url: 'https://x.com/ada' },
        { platform: 'website', url: 'http://ada.example.com' },
      ],
    });

    expect(response.status).toBe(422);
    expect(await problemOf(response)).toMatchObject({
      code: 'social_links_invalid',
      errors: [expect.objectContaining({ path: 'links.1.url', code: 'url_not_https' })],
    });
  });

  it('answers 400 for a platform Troupe does not know', async () => {
    const { putLinks } = setup();
    const response = await putLinks('ada', {
      links: [{ platform: 'myspace', url: 'https://myspace.com/ada' }],
    });
    expect(response.status).toBe(400);
  });
});
