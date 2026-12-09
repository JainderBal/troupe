import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Asset,
  DOWNLOAD_URL_TTL_MS,
  MAX_TASK_ATTACHMENTS,
  PENDING_UPLOAD_TTL_MS,
  PROJECT_STORAGE_BYTES,
  UPLOAD_URL_TTL_MS,
} from '../domain/assets.js';
import { Unavailable } from '../domain/errors.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { CLEANUP_BATCH, type UploadTicket } from './assets.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIB = 1024 ** 3;

/** A PNG's first bytes, then zeros up to `size`. */
function png(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_SIGNATURE);
  return bytes;
}

describe('AssetService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** Members. */
  let grace: Actor;
  let alan: Actor;
  /** Not in it. */
  let linus: Actor;
  let project: Project;
  /** Grace's. */
  let trailer: Task;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, alan, linus] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
    ];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, alan.userId);
    trailer = await memory.tasks.create(grace, project.id, { title: 'Edit the trailer' });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  function requestPng(actor: Actor, size = 64, filename = 'cover.png'): Promise<UploadTicket> {
    return memory.assets.requestUpload(actor, project.id, {
      filename,
      contentType: 'image/png',
      size,
    });
  }

  /** Requests an upload, sends the file to storage and completes it, a minute after the last. */
  async function uploaded(
    actor: Actor,
    bytes: Uint8Array = png(),
    filename = 'cover.png',
  ): Promise<Asset> {
    clock.advance({ minutes: 1 });
    const ticket = await memory.assets.requestUpload(actor, project.id, {
      filename,
      size: bytes.length,
    });
    await memory.storage.upload(ticket.upload, bytes);
    return memory.assets.complete(actor, project.id, ticket.asset.id);
  }

  async function link(actor: Actor, url = 'https://www.figma.com/file/abc/'): Promise<Asset> {
    clock.advance({ minutes: 1 });
    return memory.assets.addLink(actor, project.id, { url });
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, audience, payload }) => ({ type, actorId, audience, payload }));
  }

  async function listed(actor: Actor = ada): Promise<string[]> {
    const page = await memory.assets.list(actor, project.id);
    return page.items.map(({ id }) => id);
  }

  /** A ready file of `size` bytes, as if uploaded long ago. */
  function storedFile(size: number): Asset {
    const id = randomUUID();
    return {
      id,
      projectId: project.id,
      scope: 'project',
      applicationId: null,
      kind: 'file',
      status: 'ready',
      title: 'Archive.zip',
      file: {
        name: 'Archive.zip',
        mediaType: 'application/zip',
        size,
        key: `projects/${project.id}/assets/${id}`,
      },
      url: null,
      addedBy: ada.userId,
      via: 'web',
      createdAt: clock.now(),
      expiresAt: null,
      addedAt: clock.now(),
    };
  }

  async function setStatus(status: Project['status']): Promise<void> {
    const current = await memory.projectRepository.get(project.id);
    await memory.projectRepository.update({ ...current!, status });
  }

  describe('requestUpload', () => {
    it('plans a pending file, and a URL signed for exactly its type and size', async () => {
      const ticket = await requestPng(grace, 2_048, 'Final cut/Cover art.PNG');

      expect(ticket.asset).toEqual({
        id: ticket.asset.id,
        projectId: project.id,
        scope: 'project',
        applicationId: null,
        kind: 'file',
        status: 'pending',
        title: 'Cover art.PNG',
        file: {
          name: 'Cover art.PNG',
          mediaType: 'image/png',
          size: 2_048,
          key: `projects/${project.id}/assets/${ticket.asset.id}`,
        },
        url: null,
        addedBy: grace.userId,
        via: 'web',
        createdAt: clock.now(),
        expiresAt: new Date(clock.now().getTime() + PENDING_UPLOAD_TTL_MS),
        addedAt: null,
      });
      expect(ticket.upload).toEqual({
        method: 'PUT',
        url: expect.stringMatching(/^http:\/\/localhost:4000\/api\/v1\/uploads\//) as string,
        headers: { 'Content-Type': 'image/png' },
        expiresAt: new Date(clock.now().getTime() + UPLOAD_URL_TTL_MS),
      });
      // Nobody sees it, nor hears of it, until it is completed.
      expect(await listed()).toEqual([]);
      expect(events('asset.')).toEqual([]);
    });

    it('refuses a file Troupe does not keep, or one too large for its type', async () => {
      await expect(
        memory.assets.requestUpload(grace, project.id, {
          filename: 'page.html',
          contentType: 'text/html',
          size: 10,
        }),
      ).rejects.toMatchObject({
        code: 'asset_invalid',
        fieldErrors: [{ path: 'contentType', code: 'type_not_allowed' }],
      });
      await expect(requestPng(grace, 26 * 1024 * 1024)).rejects.toMatchObject({
        code: 'asset_invalid',
        fieldErrors: [{ path: 'size', code: 'file_too_large' }],
      });
      expect(memory.storage.objects.size).toBe(0);
    });

    it('counts every file of the project, unfinished uploads included, against its room', async () => {
      await requestPng(grace, 1_024);
      const stored = PROJECT_STORAGE_BYTES - 2 * GIB;
      await memory.assetRepository.insert(storedFile(stored));

      const video = { filename: 'cut.mp4', contentType: 'video/mp4' };
      await expect(
        memory.assets.requestUpload(alan, project.id, { ...video, size: 2 * GIB }),
      ).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'storage_full',
        details: { usedBytes: stored + 1_024, limitBytes: PROJECT_STORAGE_BYTES },
      });
      await expect(
        memory.assets.requestUpload(alan, project.id, { ...video, size: 2 * GIB - 1_024 }),
      ).resolves.toMatchObject({ asset: { status: 'pending' } });
    });

    it('is for members and their agents (#28), while the project is open', async () => {
      await expect(requestPng(linus)).rejects.toMatchObject({ code: 'project_not_found' });
      const byAgent = await uploaded(agent(grace));
      expect(byAgent).toMatchObject({ status: 'ready', addedBy: grace.userId, via: 'claude_code' });
      await setStatus('done');
      await expect(requestPng(grace)).rejects.toMatchObject({ code: 'project_done' });
    });
  });

  describe('complete', () => {
    it("makes an uploaded file the project's once storage holds what was announced", async () => {
      const ticket = await requestPng(grace);
      await memory.storage.upload(ticket.upload, png());
      clock.advance({ minutes: 2 });

      const ready = await memory.assets.complete(grace, project.id, ticket.asset.id);

      expect(ready).toEqual({
        ...ticket.asset,
        status: 'ready',
        expiresAt: null,
        addedAt: clock.now(),
      });
      expect(await listed(alan)).toEqual([ready.id]);
      expect(events('asset.')).toEqual([
        {
          type: 'asset.added',
          actorId: grace.userId,
          audience: { kind: 'members' },
          payload: {
            assetId: ready.id,
            kind: 'file',
            title: 'cover.png',
            mediaType: 'image/png',
            size: 64,
          },
        },
      ]);

      // Completing it again returns it as it is.
      clock.advance({ minutes: 1 });
      expect(await memory.assets.complete(grace, project.id, ready.id)).toEqual(ready);
      expect(events('asset.')).toHaveLength(1);
    });

    it("is the uploader's alone: to anyone else an unfinished upload does not exist", async () => {
      const ticket = await requestPng(grace);
      await memory.storage.upload(ticket.upload, png());

      for (const actor of [ada, alan]) {
        await expect(
          memory.assets.complete(actor, project.id, ticket.asset.id),
        ).rejects.toMatchObject({ code: 'asset_not_found' });
        await expect(memory.assets.get(actor, project.id, ticket.asset.id)).rejects.toMatchObject({
          code: 'asset_not_found',
        });
      }
      await expect(
        memory.assets.complete(linus, project.id, ticket.asset.id),
      ).rejects.toMatchObject({ code: 'project_not_found' });
      expect(await memory.assets.get(grace, project.id, ticket.asset.id)).toEqual(ticket.asset);
      await expect(memory.assets.complete(grace, project.id, 'nope')).rejects.toMatchObject({
        code: 'asset_not_found',
      });
    });

    it('waits for the file to reach storage', async () => {
      const ticket = await requestPng(grace);
      await expect(
        memory.assets.complete(grace, project.id, ticket.asset.id),
      ).rejects.toMatchObject({ kind: 'invalid_state', code: 'upload_missing' });
    });

    it('deletes a stored file that is not the one announced, and lets it be sent again', async () => {
      const ticket = await requestPng(grace);
      const notAPng = new TextEncoder().encode('x'.repeat(64));
      await memory.storage.upload(ticket.upload, notAPng);

      await expect(
        memory.assets.complete(grace, project.id, ticket.asset.id),
      ).rejects.toMatchObject({
        kind: 'validation',
        code: 'upload_mismatch',
        fieldErrors: [{ path: 'contentType', code: 'content_mismatch' }],
      });
      expect(memory.storage.objects.size).toBe(0);
      expect(await memory.assets.get(grace, project.id, ticket.asset.id)).toMatchObject({
        status: 'pending',
      });

      await memory.storage.upload(ticket.upload, png());
      await expect(
        memory.assets.complete(grace, project.id, ticket.asset.id),
      ).resolves.toMatchObject({ status: 'ready' });
    });

    it('refuses a stored file of another size or type than announced', async () => {
      const ticket = await requestPng(grace);
      const key = ticket.asset.file!.key;

      memory.storage.objects.set(key, { body: png(65), contentType: 'image/png' });
      await expect(
        memory.assets.complete(grace, project.id, ticket.asset.id),
      ).rejects.toMatchObject({ fieldErrors: [{ path: 'size', code: 'size_mismatch' }] });

      memory.storage.objects.set(key, { body: png(), contentType: 'image/jpeg' });
      await expect(
        memory.assets.complete(grace, project.id, ticket.asset.id),
      ).rejects.toMatchObject({ fieldErrors: [{ path: 'contentType', code: 'type_mismatch' }] });
      expect(memory.storage.objects.has(key)).toBe(false);
    });

    it('refuses an upload left too long', async () => {
      const ticket = await requestPng(grace);
      await memory.storage.upload(ticket.upload, png());

      clock.advance({ ms: PENDING_UPLOAD_TTL_MS });
      await expect(
        memory.assets.complete(grace, project.id, ticket.asset.id),
      ).rejects.toMatchObject({ code: 'upload_expired' });
    });
  });

  describe('addLink', () => {
    it('adds a link at once, named after its address unless given a title', async () => {
      const figma = await link(grace);
      const brief = await memory.assets.addLink(alan, project.id, {
        url: 'https://docs.example.com/brief',
        title: '  Launch brief ',
      });

      expect(figma).toMatchObject({
        kind: 'link',
        status: 'ready',
        title: 'figma.com/file/abc',
        url: 'https://www.figma.com/file/abc/',
        file: null,
        addedBy: grace.userId,
        addedAt: clock.now(),
      });
      expect(brief.title).toBe('Launch brief');
      expect(events('asset.').map(({ payload }) => payload)).toEqual([
        { assetId: figma.id, kind: 'link', title: figma.title, mediaType: null, size: null },
        { assetId: brief.id, kind: 'link', title: 'Launch brief', mediaType: null, size: null },
      ]);
    });

    it('refuses anything but a web address', async () => {
      await expect(
        memory.assets.addLink(grace, project.id, { url: 'javascript:alert(1)' }),
      ).rejects.toMatchObject({
        code: 'asset_invalid',
        fieldErrors: [{ code: 'url_scheme_not_allowed' }],
      });
      // An agent keeps links as its person (#28).
      expect(await link(agent(grace))).toMatchObject({ kind: 'link', via: 'claude_code' });
    });
  });

  describe('list', () => {
    it('pages through ready files and links, the latest first, of one kind if asked', async () => {
      const figma = await link(grace);
      const cover = await uploaded(alan);
      await requestPng(ada);
      const brief = await link(ada, 'https://docs.example.com/brief');

      const first = await memory.assets.list(grace, project.id, { limit: 2 });
      expect(first.items.map(({ id }) => id)).toEqual([brief.id, cover.id]);
      const second = await memory.assets.list(grace, project.id, {
        limit: 2,
        cursor: first.nextCursor,
      });
      expect(second).toEqual({ items: [figma], nextCursor: null });

      const links = await memory.assets.list(agent(grace), project.id, { kind: 'link' });
      expect(links.items.map(({ id }) => id)).toEqual([brief.id, figma.id]);
      const files = await memory.assets.list(grace, project.id, { kind: 'file' });
      expect(files.items).toEqual([cover]);
    });

    it('refuses a cursor no page handed out, and anyone outside the project', async () => {
      await expect(
        memory.assets.list(grace, project.id, { cursor: encodeCursor(['yesterday', 'x']) }),
      ).rejects.toMatchObject({ code: 'invalid_cursor' });
      await expect(memory.assets.list(linus, project.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });
  });

  describe('download', () => {
    it('signs a short-lived download that serves the file as an attachment, agents included', async () => {
      const cover = await uploaded(grace, png(), 'Cover art.png');

      const download = await memory.assets.download(agent(alan), project.id, cover.id);

      expect(download.expiresAt).toEqual(new Date(clock.now().getTime() + DOWNLOAD_URL_TTL_MS));
      expect(await memory.storage.download(download.url)).toEqual({
        body: png(),
        contentType: 'image/png',
        contentDisposition: `attachment; filename="Cover art.png"; filename*=UTF-8''Cover%20art.png`,
      });
      clock.advance({ ms: DOWNLOAD_URL_TTL_MS });
      await expect(memory.storage.download(download.url)).rejects.toMatchObject({
        code: 'url_expired',
      });
    });

    it('serves text as UTF-8', async () => {
      const notes = await uploaded(grace, new TextEncoder().encode('Shot list: café'), 'notes.txt');
      const { url } = await memory.assets.download(grace, project.id, notes.id);
      expect(await memory.storage.download(url)).toMatchObject({
        contentType: 'text/plain; charset=utf-8',
      });
    });

    it('has nothing to download for a link, nor for an upload not completed', async () => {
      const figma = await link(grace);
      await expect(memory.assets.download(grace, project.id, figma.id)).rejects.toMatchObject({
        code: 'asset_is_link',
      });
      const ticket = await requestPng(grace);
      await expect(
        memory.assets.download(grace, project.id, ticket.asset.id),
      ).rejects.toMatchObject({ code: 'upload_incomplete' });
      await expect(memory.assets.download(ada, project.id, ticket.asset.id)).rejects.toMatchObject({
        code: 'asset_not_found',
      });
    });
  });

  describe('delete', () => {
    it('lets members delete what they added, and owners anything', async () => {
      const figma = await link(grace);
      const cover = await uploaded(alan);

      await expect(memory.assets.delete(alan, project.id, figma.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(memory.assets.delete(agent(grace), project.id, figma.id)).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      await memory.assets.delete(grace, project.id, figma.id);
      await memory.assets.delete(ada, project.id, cover.id);

      expect(await listed()).toEqual([]);
      expect(events('asset.deleted').map(({ actorId, payload }) => [actorId, payload])).toEqual([
        [grace.userId, expect.objectContaining({ assetId: figma.id, kind: 'link' })],
        [ada.userId, expect.objectContaining({ assetId: cover.id, kind: 'file' })],
      ]);
      await expect(memory.assets.delete(ada, project.id, cover.id)).rejects.toMatchObject({
        code: 'asset_not_found',
      });
      // The stored object goes with the next cleanup.
      expect(memory.storage.objects.has(cover.file!.key)).toBe(true);
      expect(await memory.assets.cleanUp()).toEqual({ expired: 0, unused: 0, deleted: 1 });
      expect(memory.storage.objects.size).toBe(0);
    });

    it("keeps a deleted file's key while storage refuses to delete it, until it is back", async () => {
      const cover = await uploaded(alan);
      await memory.assets.delete(alan, project.id, cover.id);

      // As on a server moved from a bucket to STORAGE_DRIVER=none (#32).
      const notSetUp = new Unavailable('storage_not_configured', 'No file storage.');
      vi.spyOn(memory.storage, 'delete').mockRejectedValueOnce(notSetUp);
      await expect(memory.assets.cleanUp()).rejects.toMatchObject({
        code: 'storage_not_configured',
      });
      expect(memory.storage.objects.has(cover.file!.key)).toBe(true);
      expect(await memory.assets.cleanUp()).toEqual({ expired: 0, unused: 0, deleted: 1 });
      expect(memory.storage.objects.size).toBe(0);
    });

    it('drops an unfinished upload without telling anyone', async () => {
      const ticket = await requestPng(grace);
      await memory.assets.delete(grace, project.id, ticket.asset.id);
      await expect(memory.assets.get(grace, project.id, ticket.asset.id)).rejects.toMatchObject({
        code: 'asset_not_found',
      });
      expect(events('asset.')).toEqual([]);
    });
  });

  describe('task attachments', () => {
    it("attach to tasks their creator or assignee may change, in the order they're attached", async () => {
      const cover = await uploaded(alan);
      const figma = await link(ada);

      expect(await memory.assets.attach(grace, project.id, trailer.id, figma.id)).toEqual([figma]);
      clock.advance({ minutes: 1 });
      expect(await memory.assets.attach(ada, project.id, trailer.id, cover.id)).toEqual([
        figma,
        cover,
      ]);
      expect(await memory.assets.attachments(agent(alan), project.id, trailer.id)).toEqual([
        figma,
        cover,
      ]);
      await expect(
        memory.assets.attach(alan, project.id, trailer.id, cover.id),
      ).rejects.toMatchObject({ code: 'not_allowed' });
      // An agent changes only the tasks its person may (#28).
      await expect(
        memory.assets.attach(agent(alan), project.id, trailer.id, cover.id),
      ).rejects.toMatchObject({ code: 'not_allowed' });

      expect(events('task.asset_')).toEqual([
        {
          type: 'task.asset_attached',
          actorId: grace.userId,
          audience: { kind: 'members' },
          payload: {
            taskId: trailer.id,
            title: 'Edit the trailer',
            assetId: figma.id,
            assetKind: 'link',
            assetTitle: figma.title,
          },
        },
        expect.objectContaining({ type: 'task.asset_attached', actorId: ada.userId }),
      ]);
      // Attaching it again changes nothing.
      expect(await memory.assets.attach(grace, project.id, trailer.id, figma.id)).toEqual([
        figma,
        cover,
      ]);
      expect(events('task.asset_')).toHaveLength(2);
    });

    it('attach only ready files and links of the project, to tasks of the project', async () => {
      const ticket = await requestPng(grace);
      const elsewhere = (await memory.projects.create(grace, { title: 'Side quest' })).project;
      const theirs = await memory.assets.addLink(grace, elsewhere.id, {
        url: 'https://example.com',
      });

      for (const assetId of [ticket.asset.id, theirs.id, 'nope', randomUUID()]) {
        await expect(
          memory.assets.attach(grace, project.id, trailer.id, assetId),
        ).rejects.toMatchObject({ code: 'asset_not_found' });
      }
      const figma = await link(grace);
      await expect(
        memory.assets.attach(grace, project.id, randomUUID(), figma.id),
      ).rejects.toMatchObject({ code: 'task_not_found' });
      await expect(memory.assets.attachments(grace, project.id, 'nope')).rejects.toMatchObject({
        code: 'task_not_found',
      });
    });

    it(`hold at most ${MAX_TASK_ATTACHMENTS} per task`, async () => {
      for (let index = 0; index < MAX_TASK_ATTACHMENTS; index += 1) {
        const added = await link(grace, `https://example.com/${index}`);
        await memory.assets.attach(grace, project.id, trailer.id, added.id);
      }
      const extra = await link(grace, 'https://example.com/extra');
      await expect(
        memory.assets.attach(grace, project.id, trailer.id, extra.id),
      ).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'too_many_attachments',
        details: { limit: MAX_TASK_ATTACHMENTS },
      });
    });

    it('come off a task, the asset staying in the project, and go with a deleted asset', async () => {
      const figma = await link(grace);
      const cover = await uploaded(grace);
      await memory.assets.attach(grace, project.id, trailer.id, figma.id);
      await memory.assets.attach(grace, project.id, trailer.id, cover.id);

      await memory.assets.detach(grace, project.id, trailer.id, figma.id);
      await memory.assets.detach(grace, project.id, trailer.id, figma.id);
      await memory.assets.detach(grace, project.id, trailer.id, 'nope');
      expect(await memory.assets.attachments(grace, project.id, trailer.id)).toEqual([cover]);
      expect(await listed()).toEqual([cover.id, figma.id]);
      expect(events('task.asset_detached')).toEqual([
        expect.objectContaining({
          actorId: grace.userId,
          payload: expect.objectContaining({ taskId: trailer.id, assetId: figma.id }) as object,
        }),
      ]);
      await expect(
        memory.assets.detach(alan, project.id, trailer.id, cover.id),
      ).rejects.toMatchObject({ code: 'not_allowed' });

      await memory.assets.delete(grace, project.id, cover.id);
      expect(await memory.assets.attachments(grace, project.id, trailer.id)).toEqual([]);
    });
  });

  describe('cleanUp', () => {
    it('removes uploads nobody completed in time, and deletes their stored objects', async () => {
      const abandoned = await requestPng(grace);
      await memory.storage.upload(abandoned.upload, png());
      const cover = await uploaded(grace);
      clock.advance({ ms: PENDING_UPLOAD_TTL_MS });

      expect(await memory.assets.cleanUp()).toEqual({ expired: 1, unused: 0, deleted: 1 });
      expect([...memory.storage.objects.keys()]).toEqual([cover.file!.key]);
      expect(await memory.assets.cleanUp()).toEqual({ expired: 0, unused: 0, deleted: 0 });
    });

    it('works through more than a batch, and the objects of a deleted project', async () => {
      const count = CLEANUP_BATCH + 5;
      for (let index = 0; index < count; index += 1) await requestPng(grace);
      await uploaded(grace);
      clock.advance({ ms: PENDING_UPLOAD_TTL_MS });
      expect(await memory.assets.cleanUp()).toEqual({ expired: count, unused: 0, deleted: count });

      await memory.projectRepository.delete(project.id);
      expect(await memory.assets.cleanUp()).toEqual({ expired: 0, unused: 0, deleted: 1 });
      expect(memory.storage.objects.size).toBe(0);
    });

    it('keeps what storage failed to delete for the next run', async () => {
      const cover = await uploaded(grace);
      await memory.assets.delete(grace, project.id, cover.id);
      memory.storage.outage = true;
      await expect(memory.assets.cleanUp()).rejects.toMatchObject({
        code: 'storage_unavailable',
      });

      memory.storage.outage = false;
      expect(await memory.assets.cleanUp()).toEqual({ expired: 0, unused: 0, deleted: 1 });
      expect(memory.storage.objects.size).toBe(0);
    });
  });
});
