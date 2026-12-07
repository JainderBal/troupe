import { describe, expect, it } from 'vitest';
import { NoObjectStorage } from '../../infra/no-storage.js';
import { createTestApp, type TestAppOptions } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { addMember } from '../../testing/projects.js';
import type { Problem } from '../problem.js';

interface AssetBody {
  id: string;
  projectId: string;
  kind: string;
  status: string;
  title: string;
  file: { name: string; mediaType: string; size: number } | null;
  url: string | null;
  addedBy: string;
  via: string;
  createdAt: string;
  addedAt: string | null;
  expiresAt: string | null;
}

interface TicketBody {
  asset: AssetBody;
  upload: { method: string; url: string; headers: Record<string, string>; expiresAt: string };
}

/** A PNG's signature, then zeros up to `size` bytes. */
function png(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

async function setup(options: TestAppOptions = {}) {
  const testApp = createTestApp(options);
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
  const idOf = async (name: string) =>
    ((await (await call('GET', '/api/v1/me', name)).json()) as { id: string }).id;
  const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
  const { id: projectId } = (await created.json()) as { id: string };
  const project = `/api/v1/projects/${projectId}`;
  const [ada, grace] = [await idOf('ada'), await idOf('grace')];
  await addMember(projects, projectId, grace);

  /** Sends bytes to a signed upload URL as a browser does: no session, the URL's headers. */
  const put = (url: string, bytes: Uint8Array, headers: Record<string, string> = {}) =>
    app.request(new URL(url).pathname, {
      method: 'PUT',
      headers: { 'Content-Length': String(bytes.length), ...headers },
      body: bytes,
    });
  const requestUpload = async (name: string, body: unknown) => {
    const response = await call('POST', `${project}/assets/uploads`, name, body);
    expect(response.status).toBe(201);
    return (await response.json()) as TicketBody;
  };
  /** Uploads a file through the three steps. */
  const upload = async (name: string, bytes = png(), filename = 'Cover art.png') => {
    const ticket = await requestUpload(name, { filename, size: bytes.length });
    expect((await put(ticket.upload.url, bytes, ticket.upload.headers)).status).toBe(204);
    const completed = await call('POST', `${project}/assets/${ticket.asset.id}/complete`, name);
    expect(completed.status).toBe(200);
    return (await completed.json()) as AssetBody;
  };
  const addLink = async (name: string, url = 'https://www.figma.com/file/abc') => {
    const response = await call('POST', `${project}/assets/links`, name, { url });
    expect(response.status).toBe(201);
    return (await response.json()) as AssetBody;
  };
  return {
    ...testApp,
    call,
    put,
    requestUpload,
    upload,
    addLink,
    project,
    projectId,
    ada,
    grace,
  };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('file and link routes', () => {
  it('upload a file in three steps: plan it, send it to its signed URL, complete it', async () => {
    const { call, put, requestUpload, project, projectId, grace } = await setup();

    const ticket = await requestUpload('grace', {
      filename: 'Cover art.png',
      contentType: 'image/png',
      size: 64,
    });
    expect(ticket).toEqual({
      asset: {
        id: expect.any(String) as string,
        projectId,
        kind: 'file',
        status: 'pending',
        title: 'Cover art.png',
        file: { name: 'Cover art.png', mediaType: 'image/png', size: 64 },
        url: null,
        addedBy: grace,
        via: 'web',
        createdAt: '2026-02-01T10:00:00.000Z',
        addedAt: null,
        expiresAt: '2026-02-01T16:00:00.000Z',
      },
      upload: {
        method: 'PUT',
        url: expect.stringMatching(/^http:\/\/localhost:4000\/api\/v1\/uploads\/[\w-]+$/) as string,
        headers: { 'Content-Type': 'image/png' },
        expiresAt: '2026-02-01T10:15:00.000Z',
      },
    });
    const early = await call('POST', `${project}/assets/${ticket.asset.id}/complete`, 'grace');
    expect(early.status).toBe(409);
    expect((await problemOf(early)).code).toBe('upload_missing');

    // The upload URL takes no session, and is not held to the API's body limit (1 KiB here).
    const sent = await put(ticket.upload.url, png(64), ticket.upload.headers);
    expect(sent.status).toBe(204);
    const completed = await call('POST', `${project}/assets/${ticket.asset.id}/complete`, 'grace');
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({
      id: ticket.asset.id,
      status: 'ready',
      addedAt: '2026-02-01T10:00:00.000Z',
      expiresAt: null,
    });

    const listed = await call('GET', `${project}/assets`, 'ada');
    expect(await listed.json()).toEqual({
      items: [expect.objectContaining({ id: ticket.asset.id, status: 'ready' })],
      nextCursor: null,
    });
  });

  it('takes files larger than the body limit at their signed URL, and nothing else', async () => {
    const { upload, call, project } = await setup();

    const large = await upload('grace', png(8_192), 'Poster.png');
    expect(large.file).toEqual({ name: 'Poster.png', mediaType: 'image/png', size: 8_192 });

    const tooLarge = await call('POST', `${project}/assets/links`, 'grace', {
      url: `https://example.com/${'x'.repeat(2_000)}`,
    });
    expect(tooLarge.status).toBe(413);
  });

  it('refuses at the signed URL a file sent with other headers, or after it expired', async () => {
    const { put, requestUpload, clock } = await setup();
    const ticket = await requestUpload('grace', { filename: 'cover.png', size: 64 });

    const wrongType = await put(ticket.upload.url, png(), { 'Content-Type': 'text/html' });
    expect(wrongType.status).toBe(403);
    expect((await problemOf(wrongType)).code).toBe('upload_headers_mismatch');
    const altered = await put(`${ticket.upload.url}x`, png(), ticket.upload.headers);
    expect((await problemOf(altered)).code).toBe('url_invalid');

    clock.advance({ minutes: 15 });
    const late = await put(ticket.upload.url, png(), ticket.upload.headers);
    expect(late.status).toBe(403);
    expect((await problemOf(late)).code).toBe('url_expired');
  });

  it('refuses to complete a file that is not the one announced, saying what differs', async () => {
    const { call, put, requestUpload, project } = await setup();
    const ticket = await requestUpload('grace', { filename: 'cover.png', size: 64 });
    await put(ticket.upload.url, new TextEncoder().encode('x'.repeat(64)), ticket.upload.headers);

    const response = await call('POST', `${project}/assets/${ticket.asset.id}/complete`, 'grace');

    expect(response.status).toBe(422);
    expect(await problemOf(response)).toMatchObject({
      code: 'upload_mismatch',
      errors: [{ path: 'contentType', code: 'content_mismatch' }],
    });
  });

  it('refuses a file Troupe does not keep, and a malformed request', async () => {
    const { call, project } = await setup();

    const html = await call('POST', `${project}/assets/uploads`, 'grace', {
      filename: 'page.html',
      contentType: 'text/html',
      size: 10,
    });
    expect(html.status).toBe(422);
    expect(await problemOf(html)).toMatchObject({
      code: 'asset_invalid',
      errors: [{ path: 'contentType', code: 'type_not_allowed' }],
    });
    const malformed = await call('POST', `${project}/assets/uploads`, 'grace', {
      filename: 'cover.png',
      size: '64',
    });
    expect(malformed.status).toBe(400);
  });

  it('gives a short-lived URL that downloads a file as an attachment, never cached', async () => {
    const { app, call, upload, project } = await setup();
    const cover = await upload('grace');

    const response = await call('GET', `${project}/assets/${cover.id}/download`, 'ada');

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const download = (await response.json()) as { url: string; expiresAt: string };
    expect(download).toEqual({
      url: expect.stringMatching(/^http:\/\/localhost:4000\/api\/v1\/downloads\/[\w-]+$/) as string,
      expiresAt: '2026-02-01T10:05:00.000Z',
    });
    // Opened as a browser navigates: no session.
    const served = await app.request(new URL(download.url).pathname);
    expect(served.status).toBe(200);
    expect(Object.fromEntries(served.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-disposition': `attachment; filename="Cover art.png"; filename*=UTF-8''Cover%20art.png`,
      'content-length': '64',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png());
  });

  it('adds links, which have nothing to download, and deletes what its adder deletes', async () => {
    const { call, addLink, project } = await setup();
    const figma = await addLink('grace');
    expect(figma).toMatchObject({
      kind: 'link',
      status: 'ready',
      title: 'figma.com/file/abc',
      url: 'https://www.figma.com/file/abc',
      file: null,
    });

    const download = await call('GET', `${project}/assets/${figma.id}/download`, 'grace');
    expect(download.status).toBe(409);
    expect((await problemOf(download)).code).toBe('asset_is_link');
    const fetched = await call('GET', `${project}/assets/${figma.id}`, 'ada');
    expect(await fetched.json()).toEqual(figma);

    expect((await call('DELETE', `${project}/assets/${figma.id}`, 'grace')).status).toBe(204);
    const gone = await call('GET', `${project}/assets/${figma.id}`, 'grace');
    expect(gone.status).toBe(404);
    expect((await problemOf(gone)).code).toBe('asset_not_found');
  });

  it('pages files and links, of one kind if asked', async () => {
    const { call, addLink, upload, project } = await setup();
    const figma = await addLink('grace');
    const cover = await upload('ada');

    const files = await call('GET', `${project}/assets?kind=file`, 'grace');
    expect(((await files.json()) as { items: AssetBody[] }).items).toEqual([cover]);
    const first = await call('GET', `${project}/assets?limit=1`, 'grace');
    const page = (await first.json()) as { items: AssetBody[]; nextCursor: string };
    expect(page.items.map(({ id }) => id)).toHaveLength(1);
    const next = await call(
      'GET',
      `${project}/assets?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
      'grace',
    );
    const rest = (await next.json()) as { items: AssetBody[]; nextCursor: string | null };
    expect([...page.items, ...rest.items].map(({ id }) => id).sort()).toEqual(
      [figma.id, cover.id].sort(),
    );
    expect(rest.nextCursor).toBeNull();
    const badKind = await call('GET', `${project}/assets?kind=folder`, 'grace');
    expect(badKind.status).toBe(400);
  });

  it("attach files and links to a task and take them off, the task's changers only", async () => {
    const { call, addLink, upload, project } = await setup();
    const created = await call('POST', `${project}/tasks`, 'grace', { title: 'Edit the trailer' });
    const { id: taskId } = (await created.json()) as { id: string };
    const figma = await addLink('ada');
    const cover = await upload('grace');
    const attachments = `${project}/tasks/${taskId}/attachments`;

    const attached = await call('PUT', `${attachments}/${figma.id}`, 'grace');
    expect(attached.status).toBe(200);
    expect(await attached.json()).toEqual({ items: [figma] });
    await call('PUT', `${attachments}/${cover.id}`, 'ada');
    const listed = await call('GET', attachments, 'grace');
    expect(((await listed.json()) as { items: AssetBody[] }).items.map(({ id }) => id)).toEqual([
      figma.id,
      cover.id,
    ]);

    expect((await call('DELETE', `${attachments}/${figma.id}`, 'grace')).status).toBe(204);
    const after = await call('GET', attachments, 'ada');
    expect(await after.json()).toEqual({ items: [cover] });
  });

  it('attach files and links to messages, which may carry nothing else', async () => {
    const { call, addLink, upload, project } = await setup();
    const figma = await addLink('ada');
    const cover = await upload('grace');
    const channels = await call('GET', `${project}/channels`, 'grace');
    const [general] = ((await channels.json()) as { items: { id: string }[] }).items;
    const messages = `${project}/channels/${general!.id}/messages`;

    const posted = await call('POST', messages, 'grace', {
      body: '',
      assetIds: [cover.id, figma.id],
    });
    expect(posted.status).toBe(201);
    expect(await posted.json()).toMatchObject({ body: '', attachments: [cover, figma] });

    const refused = await call('POST', messages, 'grace', { body: 'See', assetIds: ['nope'] });
    expect(refused.status).toBe(400);
    const empty = await call('POST', messages, 'grace', { body: ' ', assetIds: [] });
    expect((await problemOf(empty)).code).toBe('message_invalid');
  });

  it('answers uploads with 503 on a server with no file storage, and still takes links', async () => {
    const { call, project, addLink } = await setup({
      projects: { fileStorage: new NoObjectStorage() },
      localFiles: null,
    });

    const refused = await call('POST', `${project}/assets/uploads`, 'grace', {
      filename: 'Cover art.png',
      size: 64,
    });
    expect(refused.status).toBe(503);
    expect(await problemOf(refused)).toMatchObject({
      status: 503,
      code: 'storage_not_configured',
      title: 'Not set up on this server',
    });
    // Nothing pending was kept for the refused upload.
    const none = await call('GET', `${project}/assets`, 'grace');
    expect(((await none.json()) as { items: unknown[] }).items).toEqual([]);

    const link = await addLink('grace');
    const listed = await call('GET', `${project}/assets`, 'grace');
    expect(((await listed.json()) as { items: AssetBody[] }).items).toEqual([link]);
    expect((await call('DELETE', `${project}/assets/${link.id}`, 'grace')).status).toBe(204);
  });

  it("answers the local driver's URLs with 404 when files are in a bucket", async () => {
    const { app } = await setup({ localFiles: null });

    const upload = await app.request('/api/v1/uploads/anything', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png', 'Content-Length': '4' },
      body: new Uint8Array(4),
    });
    expect(upload.status).toBe(404);
    expect((await problemOf(upload)).code).toBe('route_not_found');
    const download = await app.request('/api/v1/downloads/anything');
    expect(download.status).toBe(404);
  });
});
