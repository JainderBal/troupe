import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';
import type { HttpSettings } from '../types.js';

/** The smallest file applicants send: a PNG's signature, then nothing much. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
/** Where every request comes from, unless a test says otherwise. */
const ADDRESS = '203.0.113.7';

function setup(settings: Partial<HttpSettings> = {}) {
  const testApp = createTestApp({ settings });
  const { app, projects } = testApp;
  const call = (method: string, path: string, name: string, body?: unknown, address = ADDRESS) =>
    app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        'X-Forwarded-For': address,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const userId = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const takeHandle = async (name: string) => {
    const response = await app.request('/api/v1/me/profile', {
      method: 'PATCH',
      headers: { ...signedInAs(name), 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify({ handle: name }),
    });
    expect(response.status).toBe(200);
  };

  /** Ada's project, with Grace in it, an Editor role and its page open. */
  const openPage = async () => {
    const created = await call('POST', '/api/v1/projects', 'ada', {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    });
    expect(created.status).toBe(201);
    const { id: projectId } = (await created.json()) as { id: string };
    await addMember(projects, projectId, await userId('grace'));
    const role = await call('POST', `/api/v1/projects/${projectId}/roles`, 'ada', {
      title: 'Editor',
      pay: { kind: 'share', bps: 1_500 },
      questions: ['What have you cut before?'],
      videoRequired: true,
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: string };
    const opened = await call('POST', `/api/v1/projects/${projectId}/page/open`, 'ada');
    expect(opened.status).toBe(200);
    const { url } = (await opened.json()) as { url: string };
    expect(url.startsWith(`${TEST_WEB_ORIGIN}/p/`)).toBe(true);
    const token = url.slice(`${TEST_WEB_ORIGIN}/p/`.length);
    return { projectId, roleId, token, page: `/api/v1/pages/${token}` };
  };

  /** Uploads a PNG through the page and completes it: the file's id. */
  const upload = async (page: string, name: string) => {
    const requested = await call('POST', `${page}/uploads`, name, {
      filename: 'Reel.png',
      size: PNG.length,
    });
    expect(requested.status).toBe(201);
    const { asset, upload: signed } = (await requested.json()) as {
      asset: { id: string };
      upload: { url: string; headers: Record<string, string> };
    };
    const sent = await app.request(new URL(signed.url).pathname, {
      method: 'PUT',
      headers: { ...signed.headers, 'Content-Length': String(PNG.length) },
      body: PNG,
    });
    expect(sent.status).toBe(204);
    const completed = await call('POST', `${page}/uploads/${asset.id}/complete`, name);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ id: asset.id, status: 'ready' });
    return asset.id;
  };

  /** An application the Editor role takes, with more if given. A paid role is for adults. */
  const application = (roleId: string, more: Record<string, unknown> = {}) => ({
    roleId,
    videoUrl: 'https://www.youtube.com/watch?v=hello',
    answers: ['Two shorts and a music video.'],
    adultConfirmed: true,
    ...more,
  });

  return { ...testApp, call, userId, takeHandle, openPage, upload, application };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('applications', () => {
  it('applies with a file, and shows the owners all of it while it is open', async () => {
    const { call, userId, takeHandle, openPage, upload, application } = setup();
    const { projectId, roleId, page } = await openPage();
    await takeHandle('margaret');
    const referral = await call(
      'GET',
      `/api/v1/projects/${projectId}/members/me/referral`,
      'grace',
    );
    const { refCode } = (await referral.json()) as { refCode: string };
    const fileId = await upload(page, 'margaret');

    const applied = await call(
      'POST',
      `${page}/applications`,
      'margaret',
      application(roleId, {
        sampleLinks: ['https://vimeo.com/123'],
        assetIds: [fileId],
        ref: refCode,
      }),
    );

    expect(applied.status).toBe(201);
    const own = (await applied.json()) as { id: string; createdAt: string };
    const sent = {
      videoUrl: 'https://www.youtube.com/watch?v=hello',
      answers: ['Two shorts and a music video.'],
      sampleLinks: ['https://vimeo.com/123'],
      adultConfirmedAt: own.createdAt,
      declineMessage: null,
      createdAt: own.createdAt,
      decidedAt: null,
    };
    // The applicant's own: nothing of who brought them, or of who decides.
    expect(own).toEqual({
      id: expect.any(String) as string,
      project: { id: projectId, title: 'Night Market' },
      role: { id: roleId, title: 'Editor' },
      status: 'open',
      ...sent,
      files: [{ id: fileId, name: 'Reel.png', mediaType: 'image/png', size: PNG.length }],
    });

    const listed = await call('GET', `/api/v1/projects/${projectId}/applications`, 'ada');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      items: [
        {
          id: own.id,
          role: { id: roleId, title: 'Editor' },
          applicant: {
            userId: await userId('margaret'),
            displayName: 'margaret',
            handle: 'margaret',
            avatarUrl: null,
          },
          referrer: {
            membershipId: expect.any(String) as string,
            userId: await userId('grace'),
            displayName: 'grace',
          },
          status: 'open',
          ...sent,
          decidedBy: null,
          fileCount: 1,
        },
      ],
      nextCursor: null,
    });
    const read = await call('GET', `/api/v1/projects/${projectId}/applications/${own.id}`, 'ada');
    expect(await read.json()).toMatchObject({ id: own.id, fileCount: 1, files: [{ id: fileId }] });

    for (const [name, path] of [
      ['ada', `/api/v1/projects/${projectId}/applications/${own.id}/files/${fileId}/download`],
      ['margaret', `/api/v1/me/applications/${own.id}/files/${fileId}/download`],
    ] as const) {
      const download = await call('GET', path, name);
      expect(download.status).toBe(200);
      // A signed URL is a credential for a while: nothing keeps it.
      expect(download.headers.get('cache-control')).toBe('private, no-store');
      expect(await download.json()).toEqual({
        url: expect.any(String) as string,
        expiresAt: expect.any(String) as string,
      });
    }
  });

  it('declines with a message for the applicant, then shows the owners only their name', async () => {
    const { call, userId, takeHandle, openPage, application } = setup();
    const { projectId, roleId, page } = await openPage();
    await takeHandle('margaret');
    const applied = await call('POST', `${page}/applications`, 'margaret', application(roleId));
    const { id } = (await applied.json()) as { id: string };
    const decline = (body: unknown) =>
      call('POST', `/api/v1/projects/${projectId}/applications/${id}/decline`, 'ada', body);

    const declined = await decline({ message: 'We went another way.' });

    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({
      status: 'declined',
      declineMessage: 'We went another way.',
      decidedAt: expect.any(String) as string,
      decidedBy: await userId('ada'),
      applicant: { displayName: 'margaret', handle: null, avatarUrl: null },
      files: [],
    });
    const own = await call('GET', `/api/v1/me/applications/${id}`, 'margaret');
    expect(await own.json()).toMatchObject({
      status: 'declined',
      declineMessage: 'We went another way.',
    });
    const mine = await call('GET', '/api/v1/me/applications', 'margaret');
    expect(await mine.json()).toMatchObject({
      items: [{ id, status: 'declined' }],
      nextCursor: null,
    });

    // Declining it again changes nothing, and it can no longer be withdrawn.
    expect(await (await decline({})).json()).toMatchObject({
      declineMessage: 'We went another way.',
    });
    const withdrawn = await call('POST', `/api/v1/me/applications/${id}/withdraw`, 'margaret');
    expect(withdrawn.status).toBe(409);
    expect((await problemOf(withdrawn)).code).toBe('application_closed');
    const tooLong = await call(
      'POST',
      `/api/v1/projects/${projectId}/applications/${id}/decline`,
      'ada',
      { message: 'x'.repeat(1_001) },
    );
    expect(tooLong.status).toBe(422);
  });

  it('accepts an applicant, who joins and reads the project but not its work yet (#94)', async () => {
    const { call, userId, openPage, application } = setup();
    const { projectId, roleId, page } = await openPage();
    const applied = await call('POST', `${page}/applications`, 'margaret', application(roleId));
    const { id } = (await applied.json()) as { id: string };
    const project = `/api/v1/projects/${projectId}`;
    const accept = (name = 'ada') => call('POST', `${project}/applications/${id}/accept`, name);

    const byMember = await accept('grace');
    expect(byMember.status).toBe(403);
    expect((await problemOf(byMember)).code).toBe('not_allowed');
    const accepted = await accept();

    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      id,
      status: 'accepted',
      decidedAt: expect.any(String) as string,
      decidedBy: await userId('ada'),
    });
    // Accepting it again changes nothing.
    expect(await (await accept()).json()).toMatchObject({ id, status: 'accepted' });
    const me = await call('GET', `${project}/members/me`, 'margaret');
    expect(await me.json()).toMatchObject({ role: 'joining', roleId, displayName: 'margaret' });
    expect(await (await call('GET', project, 'margaret')).json()).toMatchObject({
      role: 'joining',
    });
    // The Editor role had one slot, so it closed.
    const roles = await call('GET', `${project}/roles`, 'margaret');
    expect(await roles.json()).toMatchObject({ items: [{ id: roleId, status: 'closed' }] });
    // The work waits for terms that include her.
    for (const path of ['/tasks', '/channels', '/assets', '/activity']) {
      const response = await call('GET', `${project}${path}`, 'margaret');
      expect(response.status).toBe(403);
      expect((await problemOf(response)).code).toBe('not_allowed');
    }
  });

  it('withdraws an application, and its applicant may apply again', async () => {
    const { call, openPage, application } = setup();
    const { projectId, roleId, page } = await openPage();
    const first = await call('POST', `${page}/applications`, 'margaret', application(roleId));
    const { id } = (await first.json()) as { id: string };

    const twice = await call('POST', `${page}/applications`, 'margaret', application(roleId));
    expect(twice.status).toBe(409);
    expect((await problemOf(twice)).code).toBe('application_exists');

    const withdraw = () => call('POST', `/api/v1/me/applications/${id}/withdraw`, 'margaret');
    const withdrawn = await withdraw();
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.json()).toMatchObject({
      id,
      status: 'withdrawn',
      decidedAt: expect.any(String) as string,
    });
    expect((await withdraw()).status).toBe(200);
    expect(
      (await call('POST', `${page}/applications`, 'margaret', application(roleId))).status,
    ).toBe(201);

    // The owners still see it among the withdrawn ones, and can't decline it now.
    const listed = await call(
      'GET',
      `/api/v1/projects/${projectId}/applications?status=withdrawn`,
      'ada',
    );
    expect(await listed.json()).toMatchObject({ items: [{ id, status: 'withdrawn' }] });
    const declined = await call(
      'POST',
      `/api/v1/projects/${projectId}/applications/${id}/decline`,
      'ada',
      {},
    );
    expect(declined.status).toBe(409);
    expect((await problemOf(declined)).code).toBe('application_closed');
  });

  it("refuses a page that isn't open, a member, what the role doesn't take, and a video file", async () => {
    const { call, openPage, application } = setup();
    const { projectId, roleId, page } = await openPage();
    const apply = (body: unknown, name = 'margaret', at = page) =>
      call('POST', `${at}/applications`, name, body);

    const nowhere = await apply(application(roleId), 'margaret', `/api/v1/pages/${'x'.repeat(22)}`);
    expect(nowhere.status).toBe(404);
    expect((await problemOf(nowhere)).code).toBe('page_not_found');

    const member = await apply(application(roleId), 'grace');
    expect(member.status).toBe(409);
    expect((await problemOf(member)).code).toBe('already_member');

    const unknownRole = await apply(application(randomUUID()));
    expect(unknownRole.status).toBe(404);
    expect((await problemOf(unknownRole)).code).toBe('role_not_found');

    const unanswered = await apply({ roleId });
    expect(unanswered.status).toBe(422);
    const problem = await problemOf(unanswered);
    expect(problem.code).toBe('application_invalid');
    expect(problem.errors?.map(({ path }) => path)).toEqual([
      'videoUrl',
      'answers',
      'adultConfirmed',
    ]);

    const video = await call('POST', `${page}/uploads`, 'margaret', {
      filename: 'Reel.mp4',
      size: 1_000,
    });
    expect(video.status).toBe(422);
    expect((await problemOf(video)).errors?.map(({ code }) => code)).toContain('video_not_allowed');

    // Someone else's application is nobody's to them.
    const applied = await apply(application(roleId));
    const { id } = (await applied.json()) as { id: string };
    const notTheirs = await call('GET', `/api/v1/me/applications/${id}`, 'linus');
    expect(notTheirs.status).toBe(404);
    expect((await problemOf(notTheirs)).code).toBe('application_not_found');

    // A closed page takes no more.
    expect((await call('POST', `/api/v1/projects/${projectId}/page/close`, 'ada')).status).toBe(
      200,
    );
    const closed = await apply(application(roleId), 'linus');
    expect(closed.status).toBe(404);
    expect((await problemOf(closed)).code).toBe('page_not_found');
  });

  it('keeps the applicant a stranger to the project itself', async () => {
    const { call, openPage, application } = setup();
    const { projectId, roleId, page } = await openPage();
    const applied = await call('POST', `${page}/applications`, 'margaret', application(roleId));
    expect(applied.status).toBe(201);

    for (const path of ['', '/roles', '/members', '/assets', '/applications']) {
      const response = await call('GET', `/api/v1/projects/${projectId}${path}`, 'margaret');
      expect(response.status).toBe(404);
      expect((await problemOf(response)).code).toBe('project_not_found');
    }
  });

  it("counts applying against the address's page limit, with viewing the page", async () => {
    const { app, call, openPage, application } = setup({
      pageRateLimit: { limit: 2, windowMs: 60_000 },
    });
    const { roleId, token, page } = await openPage();
    const viewed = await app.request(`/api/v1/public/pages/${token}`, {
      headers: { 'X-Forwarded-For': ADDRESS },
    });
    expect(viewed.status).toBe(200);
    expect(
      (await call('POST', `${page}/applications`, 'margaret', application(roleId))).status,
    ).toBe(201);

    const limited = await call('POST', `${page}/applications`, 'linus', application(roleId));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect((await problemOf(limited)).code).toBe('rate_limited');
    // Another address has its own count.
    const elsewhere = await call(
      'POST',
      `${page}/applications`,
      'linus',
      application(roleId),
      '198.51.100.9',
    );
    expect(elsewhere.status).toBe(201);
  });

  it("never writes the page's token to the log", async () => {
    const { call, openPage, upload, application, logger } = setup();
    const { roleId, token, page } = await openPage();

    await upload(page, 'margaret');
    await call('POST', `${page}/applications`, 'margaret', application(roleId));

    expect(JSON.stringify(logger.entries)).not.toContain(token);
    const paths = logger.entries
      .filter(({ message }) => message === 'request')
      .map(({ fields }) => fields.path);
    expect(paths).toContain('/api/v1/pages/:token/uploads');
    expect(paths).toContain('/api/v1/pages/:token/applications');
  });
});
