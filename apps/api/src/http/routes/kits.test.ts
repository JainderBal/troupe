import { describe, expect, it } from 'vitest';
import { DEFAULT_KIT_TEXTS, MAX_KIT_TEXT_LENGTH } from '../../domain/kits.js';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

const POST = 'https://www.youtube.com/watch?v=nightmarket';

/**
 * Ada's project, with Grace in it and Linus joining it, its page open. Requests may be as large as
 * a whole template, which the test app's usual limit is not.
 */
async function setup() {
  const testApp = createTestApp({ settings: { bodyLimitBytes: 64 * 1_024 } });
  const { app, projects } = testApp;
  const call = (
    method: string,
    path: string,
    name: string,
    body?: unknown,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...headers,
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
  const grace = await addMember(projects, projectId, await userId('grace'));
  const linus = await addMember(projects, projectId, await userId('linus'), 'joining');
  const { url } = (await json(
    await call('POST', `/api/v1/projects/${projectId}/page/open`, 'ada'),
    200,
  )) as { url: string };
  const token = url.slice(`${TEST_WEB_ORIGIN}/p/`.length);
  const kit = `/api/v1/projects/${projectId}/kit`;
  return { ...testApp, call, json, userId, projectId, token, grace, linus, kit };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

const blank = { autoDmKeyword: null, dmText: null, pitchCaption: null, releaseCaption: null };

describe('kit routes', () => {
  it("gives each member their own kit, with the template's version as its ETag", async () => {
    const { call, json, kit, token, grace, linus } = await setup();

    const response = await call('GET', kit, 'grace');

    expect(response.headers.get('etag')).toBe('"1"');
    const link = `${TEST_WEB_ORIGIN}/p/${token}?ref=${grace.refCode}`;
    const text = (written: string) => ({
      text: written.replace('{link}', link),
      written,
      own: false,
    });
    expect(await json(response, 200)).toEqual({
      template: {
        autoDmKeyword: null,
        ...DEFAULT_KIT_TEXTS,
        updatedBy: null,
        updatedAt: null,
        version: 1,
      },
      kit: {
        membershipId: grace.id,
        refCode: grace.refCode,
        link,
        pageStatus: 'open',
        autoDmKeyword: null,
        texts: {
          dmText: text(DEFAULT_KIT_TEXTS.dmText),
          pitchCaption: text(DEFAULT_KIT_TEXTS.pitchCaption),
          releaseCaption: text(DEFAULT_KIT_TEXTS.releaseCaption),
        },
        releasePostUrl: null,
        releasePostedAt: null,
        via: null,
        updatedAt: null,
      },
      counts: { visits: 0, applications: 0, backers: 0 },
      releaseDate: null,
    });
    expect((await json(await call('GET', kit, 'linus'), 200)).kit).toMatchObject({
      link: `${TEST_WEB_ORIGIN}/p/${token}?ref=${linus.refCode}`,
    });
  });

  it("counts the visits and applications that came through a member's link", async () => {
    const { app, call, json, kit, token, projectId, grace } = await setup();
    const { id: roleId } = (await json(
      await call('POST', `/api/v1/projects/${projectId}/roles`, 'ada', {
        title: 'Runner',
        pay: { kind: 'credit' },
        videoRequired: false,
      }),
      201,
    )) as { id: string };
    for (const address of ['203.0.113.1', '203.0.113.2']) {
      const viewed = await app.request(`/api/v1/public/pages/${token}?ref=${grace.refCode}`, {
        headers: { 'X-Forwarded-For': address, 'User-Agent': 'Mozilla/5.0 (Macintosh)' },
      });
      expect(viewed.status).toBe(200);
    }
    await json(
      await call('POST', `/api/v1/pages/${token}/applications`, 'margaret', {
        roleId,
        ref: grace.refCode,
      }),
      201,
    );

    expect((await json(await call('GET', kit, 'grace'), 200)).counts).toEqual({
      visits: 2,
      applications: 1,
      backers: 0,
    });
    expect((await json(await call('GET', kit, 'ada'), 200)).counts).toEqual({
      visits: 0,
      applications: 0,
      backers: 0,
    });
  });

  it('lets an owner replace the template as of the ETag they loaded', async () => {
    const { call, json, kit, userId } = await setup();
    const template = { ...blank, autoDmKeyword: 'NIGHT', dmText: 'Here it is: {link}' };

    const replaced = await call('PUT', `${kit}/template`, 'ada', template, { 'If-Match': '"1"' });

    expect(replaced.headers.get('etag')).toBe('"2"');
    expect(await json(replaced, 200)).toEqual({
      autoDmKeyword: 'NIGHT',
      dmText: 'Here it is: {link}',
      pitchCaption: DEFAULT_KIT_TEXTS.pitchCaption,
      releaseCaption: DEFAULT_KIT_TEXTS.releaseCaption,
      updatedBy: await userId('ada'),
      updatedAt: expect.any(String) as string,
      version: 2,
    });
    const forGrace = await call('GET', kit, 'grace');
    expect(forGrace.headers.get('etag')).toBe('"2"');
    expect((await json(forGrace, 200)).kit).toMatchObject({
      autoDmKeyword: 'NIGHT',
      texts: { dmText: { written: 'Here it is: {link}', own: false } },
    });
  });

  it('refuses a stale ETag, none, a member, a template that is not valid, and fields it does not know', async () => {
    const { call, kit } = await setup();
    await call(
      'PUT',
      `${kit}/template`,
      'ada',
      { ...blank, dmText: 'DM: {link}' },
      {
        'If-Match': '"1"',
      },
    );

    const stale = await call('PUT', `${kit}/template`, 'ada', blank, { 'If-Match': '"1"' });
    expect(stale.status).toBe(412);
    expect(await problemOf(stale)).toMatchObject({
      code: 'stale_version',
      details: { currentVersion: 2 },
    });
    expect((await call('PUT', `${kit}/template`, 'ada', blank)).status).toBe(400);
    const member = await call('PUT', `${kit}/template`, 'grace', blank, { 'If-Match': '"2"' });
    expect(member.status).toBe(403);
    expect((await problemOf(member)).code).toBe('not_allowed');
    const invalid = await call(
      'PUT',
      `${kit}/template`,
      'ada',
      { ...blank, autoDmKeyword: 'night market' },
      { 'If-Match': '"2"' },
    );
    expect(invalid.status).toBe(422);
    expect(await problemOf(invalid)).toMatchObject({
      code: 'kit_invalid',
      errors: [expect.objectContaining({ path: 'autoDmKeyword', code: 'keyword_invalid' })],
    });
    const partial = await call(
      'PUT',
      `${kit}/template`,
      'ada',
      { dmText: 'DM: {link}' },
      {
        'If-Match': '"2"',
      },
    );
    expect(partial.status).toBe(400);
    const unknown = await call(
      'PUT',
      `${kit}/template`,
      'ada',
      { ...blank, link: 'x' },
      {
        'If-Match': '"2"',
      },
    );
    expect(unknown.status).toBe(400);
  });

  it('lets a member rewrite their own texts, and go back to the template', async () => {
    const { call, json, kit } = await setup();

    const mine = await json(
      await call('PATCH', `${kit}/me`, 'linus', { pitchCaption: 'Join us: {link}' }),
      200,
    );

    expect(mine.kit).toMatchObject({
      texts: {
        pitchCaption: { written: 'Join us: {link}', own: true },
        dmText: { written: DEFAULT_KIT_TEXTS.dmText, own: false },
      },
      via: 'web',
      updatedAt: expect.any(String) as string,
    });
    const reset = await json(
      await call('PATCH', `${kit}/me`, 'linus', { pitchCaption: null }),
      200,
    );
    expect(reset.kit).toMatchObject({
      texts: { pitchCaption: { written: DEFAULT_KIT_TEXTS.pitchCaption, own: false } },
    });
    const tooLong = await call('PATCH', `${kit}/me`, 'linus', {
      dmText: 'x'.repeat(MAX_KIT_TEXT_LENGTH + 1),
    });
    expect(tooLong.status).toBe(422);
    expect(await problemOf(tooLong)).toMatchObject({
      code: 'kit_invalid',
      errors: [expect.objectContaining({ path: 'dmText', code: 'text_too_long' })],
    });
    expect((await call('PATCH', `${kit}/me`, 'linus', { autoDmKeyword: 'MINE' })).status).toBe(400);
  });

  it('marks a part posted at its https link, and shows everyone who has posted', async () => {
    const { call, json, kit, userId, grace, linus } = await setup();

    const refused = await call('POST', `${kit}/me/release-post`, 'grace', {
      url: 'http://example.com/post',
    });
    expect(refused.status).toBe(422);
    expect(await problemOf(refused)).toMatchObject({
      code: 'release_post_invalid',
      errors: [expect.objectContaining({ path: 'url', code: 'url_not_https' })],
    });
    const posted = await json(
      await call('POST', `${kit}/me/release-post`, 'grace', { url: POST }),
      200,
    );
    expect(posted.kit).toMatchObject({
      releasePostUrl: POST,
      releasePostedAt: expect.any(String) as string,
    });

    const board = await json(await call('GET', `${kit}/release`, 'linus'), 200);

    expect(board).toEqual({
      releaseDate: null,
      members: [
        {
          membershipId: expect.any(String) as string,
          person: expect.objectContaining({ userId: await userId('ada') }) as unknown,
          releasePostUrl: null,
          releasePostedAt: null,
        },
        {
          membershipId: grace.id,
          person: expect.objectContaining({
            userId: grace.userId,
            displayName: 'grace',
          }) as unknown,
          releasePostUrl: POST,
          releasePostedAt: (posted.kit as { releasePostedAt: string }).releasePostedAt,
        },
        {
          membershipId: linus.id,
          person: expect.objectContaining({ userId: linus.userId }) as unknown,
          releasePostUrl: null,
          releasePostedAt: null,
        },
      ],
    });
    expect((await call('GET', `${kit}/release`, 'alan')).status).toBe(404);
  });
});
