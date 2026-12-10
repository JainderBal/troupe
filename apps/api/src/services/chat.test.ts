import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '../domain/assets.js';
import { type Channel, MAX_MESSAGE_ATTACHMENTS, type Message } from '../domain/chat.js';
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
import { MAX_LISTED_THREADS } from './chat.js';

describe('ChatService', () => {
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

  async function giveHandle(actor: Actor, handle: string): Promise<void> {
    const user = await identity.users.get(actor.userId);
    await identity.profiles.updateProfile(actor, user!.version, { handle });
  }

  /** The project's channel and the actor's lane, as their list starts. */
  async function opened(actor: Actor): Promise<{ general: Channel; lane: Channel }> {
    const [general, lane] = await memory.chat.channels(actor, project.id);
    return { general: general!.channel, lane: lane!.channel };
  }

  async function threadOf(task: Task, actor: Actor = ada): Promise<Channel> {
    const [thread] = await memory.chat.channels(actor, project.id, { taskId: task.id });
    return thread!.channel;
  }

  async function post(actor: Actor, channel: Channel, body: string): Promise<Message> {
    clock.advance({ minutes: 1 });
    return (await memory.chat.post(actor, project.id, channel.id, { body })).message;
  }

  async function bodies(actor: Actor, channel: Channel): Promise<(string | null)[]> {
    const page = await memory.chat.messages(actor, project.id, channel.id);
    return page.items.map(({ message }) => (message.deletedAt === null ? message.body : null));
  }

  function events(prefix = 'message.') {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, audience, payload }) => ({ type, actorId, audience, payload }));
  }

  /** A small PNG the actor uploaded to the project. */
  async function uploadedPng(actor: Actor): Promise<Asset> {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const ticket = await memory.assets.requestUpload(actor, project.id, {
      filename: 'still.png',
      size: bytes.length,
    });
    await memory.storage.upload(ticket.upload, bytes);
    return memory.assets.complete(actor, project.id, ticket.asset.id);
  }

  async function setStatus(status: Project['status']): Promise<void> {
    const current = await memory.projectRepository.get(project.id);
    await memory.projectRepository.update({ ...current!, status });
  }

  describe('channels', () => {
    it("opens the project's channel and the member's own lane, the same ones each time", async () => {
      const first = await memory.chat.channels(grace, project.id);

      expect(first).toEqual([
        {
          channel: expect.objectContaining({
            kind: 'project',
            taskId: null,
            ownerId: null,
          }) as object,
          taskTitle: null,
        },
        {
          channel: expect.objectContaining({
            kind: 'lane',
            taskId: null,
            ownerId: grace.userId,
          }) as object,
          taskTitle: null,
        },
      ]);
      expect(await memory.chat.channels(grace, project.id)).toEqual(first);
      // Agents read the channels too.
      expect(await memory.chat.channels(agent(grace), project.id)).toEqual(first);
    });

    it('gives each member a lane of their own, which only they list', async () => {
      const ofGrace = await opened(grace);
      const ofAda = await opened(ada);

      expect(ofAda.general).toEqual(ofGrace.general);
      expect(ofAda.lane.id).not.toBe(ofGrace.lane.id);
      const listed = (await memory.chat.channels(ada, project.id)).map(({ channel }) => channel.id);
      expect(listed).not.toContain(ofGrace.lane.id);
    });

    it("lists the task threads people talk in, most recently active first, with their tasks' titles", async () => {
      const poster = await memory.tasks.create(ada, project.id, { title: 'Design the poster' });
      const quiet = await memory.tasks.create(ada, project.id, { title: 'Book the venue' });
      const [trailerThread, posterThread] = [await threadOf(trailer), await threadOf(poster)];
      await threadOf(quiet);
      await post(grace, trailerThread, 'Cut 1 is up');
      await post(ada, posterThread, 'Draft is up');

      const listed = await memory.chat.channels(alan, project.id);

      expect(listed.slice(2).map(({ channel, taskTitle }) => [channel.id, taskTitle])).toEqual([
        [posterThread.id, 'Design the poster'],
        [trailerThread.id, 'Edit the trailer'],
      ]);
      await post(alan, trailerThread, 'Looks good');
      expect((await memory.chat.channels(alan, project.id))[2]?.taskTitle).toBe('Edit the trailer');
      expect(MAX_LISTED_THREADS).toBe(100);
    });

    it("opens a task's thread on request, with no messages yet", async () => {
      const listed = await memory.chat.channels(alan, project.id, { taskId: trailer.id });

      expect(listed).toEqual([
        {
          channel: expect.objectContaining({
            kind: 'task',
            taskId: trailer.id,
            ownerId: null,
          }) as object,
          taskTitle: 'Edit the trailer',
        },
      ]);
      expect((await threadOf(trailer, grace)).id).toBe(listed[0]!.channel.id);
    });

    it('refuses a task that is not in the project, and people outside it', async () => {
      const { project: other } = await memory.projects.create(ada, { title: 'Other' });
      const elsewhere = await memory.tasks.create(ada, other.id, { title: 'Elsewhere' });
      for (const taskId of [randomUUID(), 'not-an-id', elsewhere.id]) {
        await expect(memory.chat.channels(ada, project.id, { taskId })).rejects.toMatchObject({
          code: 'task_not_found',
        });
      }
      await expect(memory.chat.channels(linus, project.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });

    it('stays closed to someone still joining, and their Claude Code (#94)', async () => {
      const { general } = await opened(ada);
      await addMember(memory, project.id, linus.userId, 'joining');
      const refused = { code: 'not_allowed', details: { action: 'workspace.read' } };
      for (const reader of [linus, agent(linus)]) {
        await expect(memory.chat.channels(reader, project.id)).rejects.toMatchObject(refused);
        await expect(memory.chat.messages(reader, project.id, general.id)).rejects.toMatchObject(
          refused,
        );
      }
    });
  });

  describe('lanes', () => {
    it("are someone else's to nobody, owners included: the 404 of no channel", async () => {
      const { lane } = await opened(grace);
      const note = await post(grace, lane, 'Rough cut: trim the intro');

      for (const actor of [ada, alan]) {
        const refused = { code: 'channel_not_found' };
        await expect(memory.chat.messages(actor, project.id, lane.id)).rejects.toMatchObject(
          refused,
        );
        await expect(
          memory.chat.post(actor, project.id, lane.id, { body: 'Hi' }),
        ).rejects.toMatchObject(refused);
        await expect(
          memory.chat.edit(actor, project.id, lane.id, note.id, note.version, { body: 'Hi' }),
        ).rejects.toMatchObject(refused);
        await expect(memory.chat.delete(actor, project.id, lane.id, note.id)).rejects.toMatchObject(
          refused,
        );
      }
      expect(await bodies(grace, lane)).toEqual(['Rough cut: trim the intro']);
      // Grace's own Claude Code works in her lane with her.
      expect(await bodies(agent(grace), lane)).toEqual(['Rough cut: trim the intro']);
    });

    it("send their events to their member alone, and stay out of everyone's feed", async () => {
      const { lane } = await opened(grace);
      await post(grace, lane, 'Rough cut: trim the intro');
      await memory.relayActivity();

      expect(events()).toEqual([
        {
          type: 'message.posted',
          actorId: grace.userId,
          audience: { kind: 'users', userIds: [grace.userId] },
          payload: expect.objectContaining({ channelId: lane.id, kind: 'lane' }) as object,
        },
      ]);
      for (const actor of [ada, grace]) {
        const feed = await memory.activity.list(actor, project.id, { type: 'message' });
        expect(feed.items).toEqual([]);
      }
    });
  });

  describe('messages', () => {
    it('finds a channel only in its own project', async () => {
      const { project: other } = await memory.projects.create(ada, { title: 'Other' });
      const [elsewhere] = await memory.chat.channels(ada, other.id);
      for (const channelId of [randomUUID(), 'not-an-id', elsewhere!.channel.id]) {
        await expect(memory.chat.messages(ada, project.id, channelId)).rejects.toMatchObject({
          code: 'channel_not_found',
        });
      }
    });

    it('pages newest first, deleted messages keeping their place without their words', async () => {
      const { general } = await opened(ada);
      const sent: Message[] = [];
      for (const body of ['One', 'Two', 'Three', 'Four'])
        sent.push(await post(grace, general, body));
      await memory.chat.delete(grace, project.id, general.id, sent[1]!.id);

      const first = await memory.chat.messages(alan, project.id, general.id, { limit: 3 });
      expect(first.items.map(({ message }) => message.body)).toEqual(['Four', 'Three', '']);
      expect(first.items[0]?.author).toMatchObject({ id: grace.userId });
      expect(first.nextCursor).not.toBeNull();

      const rest = await memory.chat.messages(alan, project.id, general.id, {
        limit: 3,
        cursor: first.nextCursor,
      });
      expect(rest.items.map(({ message }) => message.body)).toEqual(['One']);
      expect(rest.nextCursor).toBeNull();
    });

    it('refuses a cursor no page handed out', async () => {
      const { general } = await opened(ada);
      for (const cursor of ['nonsense', encodeCursor(['2026-02-01T10:00:00.000Z'])]) {
        await expect(
          memory.chat.messages(ada, project.id, general.id, { cursor }),
        ).rejects.toMatchObject({ code: 'invalid_cursor' });
      }
    });
  });

  describe('post', () => {
    it('posts cleaned Markdown, and its event names where it is, not what it says', async () => {
      const { general } = await opened(ada);
      clock.advance({ minutes: 1 });

      const view = await memory.chat.post(grace, project.id, general.id, {
        body: '  **Cut 2** is up\r\n- intro​  ',
      });

      expect(view).toEqual({
        message: {
          id: expect.any(String) as string,
          projectId: project.id,
          channelId: general.id,
          authorId: grace.userId,
          body: '**Cut 2** is up\n- intro',
          mentions: [],
          assetIds: [],
          via: 'web',
          createdAt: clock.now(),
          editedAt: null,
          deletedAt: null,
          deletedBy: null,
          version: 1,
        },
        author: expect.objectContaining({ id: grace.userId }) as object,
        attachments: [],
      });
      expect(events()).toEqual([
        {
          type: 'message.posted',
          actorId: grace.userId,
          audience: { kind: 'members' },
          payload: {
            channelId: general.id,
            kind: 'project',
            taskId: null,
            messageId: view.message.id,
            authorId: grace.userId,
            mentions: [],
            assetIds: [],
          },
        },
      ]);
      const [listed] = await memory.chat.channels(ada, project.id);
      expect(listed?.channel.lastMessageAt).toEqual(clock.now());
    });

    it('mentions the members it names who see the channel, and ignores other handles', async () => {
      await giveHandle(grace, 'grace');
      await giveHandle(alan, 'alan.turing');
      await giveHandle(linus, 'linus');
      const { general, lane } = await opened(ada);

      const inGeneral = await post(
        ada,
        general,
        '@Alan.Turing and @grace: cut 2. Not @linus, not @nobody, not `@grace`.',
      );
      expect(inGeneral.mentions).toEqual([alan.userId, grace.userId]);
      expect(events()[0]?.payload).toMatchObject({ mentions: [alan.userId, grace.userId] });

      // Nobody else sees a lane, so it mentions nobody else.
      await giveHandle(ada, 'ada');
      expect((await post(ada, lane, '@grace @ada note to self')).mentions).toEqual([ada.userId]);

      // Someone still joining (#94) reads no chat yet, so a mention doesn't reach them.
      await addMember(memory, project.id, linus.userId, 'joining');
      expect((await post(ada, general, '@linus and @grace')).mentions).toEqual([grace.userId]);
    });

    it("posts in a task's thread for every member to see", async () => {
      const thread = await threadOf(trailer, alan);
      const message = await post(alan, thread, 'Music is licensed');

      expect(await bodies(grace, thread)).toEqual(['Music is licensed']);
      expect(events()[0]).toMatchObject({
        audience: { kind: 'members' },
        payload: { channelId: thread.id, kind: 'task', taskId: trailer.id, messageId: message.id },
      });
    });

    it('refuses a message with nothing to read', async () => {
      const { general } = await opened(ada);
      await expect(
        memory.chat.post(ada, project.id, general.id, { body: ' \n​ ' }),
      ).rejects.toMatchObject({ code: 'message_invalid' });
      expect(await bodies(ada, general)).toEqual([]);
    });

    it("posts for an agent as its person, and refuses outsiders and a done project's chat", async () => {
      const { general } = await opened(ada);
      const body = { body: 'Hello' };
      const posted = await memory.chat.post(agent(ada), project.id, general.id, body);
      expect(posted.message).toMatchObject({ authorId: ada.userId, via: 'claude_code' });
      await expect(memory.chat.post(linus, project.id, general.id, body)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await setStatus('done');
      await expect(memory.chat.post(ada, project.id, general.id, body)).rejects.toMatchObject({
        code: 'project_done',
      });
      expect(await bodies(ada, general)).toEqual(['Hello']);
    });
  });

  describe('attachments', () => {
    it('carry ready files and links of the project, with or without words', async () => {
      const { general, lane } = await opened(grace);
      const still = await uploadedPng(alan);
      const figma = await memory.assets.addLink(ada, project.id, {
        url: 'https://figma.com/file/abc',
      });
      clock.advance({ minutes: 1 });

      const view = await memory.chat.post(grace, project.id, general.id, {
        body: ' ',
        assetIds: [still.id, figma.id, still.id],
      });

      expect(view.message).toMatchObject({ body: '', assetIds: [still.id, figma.id] });
      expect(view.attachments).toEqual([still, figma]);
      expect(events()[0]?.payload).toMatchObject({ assetIds: [still.id, figma.id] });
      const [listed] = (await memory.chat.messages(alan, project.id, general.id)).items;
      expect(listed?.attachments).toEqual([still, figma]);
      // A lane carries the project's files as well; they stay the project's.
      const noted = await memory.chat.post(grace, project.id, lane.id, {
        body: 'For the edit',
        assetIds: [figma.id],
      });
      expect(noted.attachments).toEqual([figma]);
    });

    it('refuse what is not a ready file or link of the project, and too many', async () => {
      const { general } = await opened(ada);
      const pending = await memory.assets.requestUpload(ada, project.id, {
        filename: 'still.png',
        size: 10,
      });
      const elsewhere = (await memory.projects.create(ada, { title: 'Side quest' })).project;
      const theirs = await memory.assets.addLink(ada, elsewhere.id, { url: 'https://example.com' });

      for (const assetId of [pending.asset.id, theirs.id, 'nope', randomUUID()]) {
        await expect(
          memory.chat.post(ada, project.id, general.id, { body: 'See', assetIds: [assetId] }),
        ).rejects.toMatchObject({
          code: 'message_invalid',
          fieldErrors: [{ path: 'assetIds', code: 'asset_not_found' }],
        });
      }
      const many = Array.from({ length: MAX_MESSAGE_ATTACHMENTS + 1 }, () => randomUUID());
      await expect(
        memory.chat.post(ada, project.id, general.id, { body: 'See', assetIds: many }),
      ).rejects.toMatchObject({ fieldErrors: [{ code: 'too_many_attachments' }] });
      await expect(
        memory.chat.post(ada, project.id, general.id, { body: '', assetIds: [] }),
      ).rejects.toMatchObject({ fieldErrors: [{ code: 'body_empty' }] });
      expect(await bodies(ada, general)).toEqual([]);
    });

    it('leave out files and links deleted since, and go with a deleted message', async () => {
      const { general } = await opened(ada);
      const still = await uploadedPng(grace);
      const figma = await memory.assets.addLink(grace, project.id, {
        url: 'https://figma.com/file/abc',
      });
      const { message } = await memory.chat.post(grace, project.id, general.id, {
        body: 'Options',
        assetIds: [figma.id, still.id],
      });

      await memory.assets.delete(grace, project.id, figma.id);
      const [kept] = (await memory.chat.messages(ada, project.id, general.id)).items;
      expect(kept?.attachments).toEqual([still]);

      await memory.chat.delete(grace, project.id, general.id, message.id);
      const [gone] = (await memory.chat.messages(ada, project.id, general.id)).items;
      expect(gone).toMatchObject({ message: { assetIds: [] }, attachments: [] });
    });

    it('let a message lose its words in an edit, unless it has nothing else', async () => {
      const { general } = await opened(ada);
      const still = await uploadedPng(grace);
      const withFile = await memory.chat.post(grace, project.id, general.id, {
        body: 'Still for the poster',
        assetIds: [still.id],
      });
      const words = await post(grace, general, 'Just words');

      const edited = await memory.chat.edit(grace, project.id, general.id, withFile.message.id, 1, {
        body: '',
      });
      expect(edited).toMatchObject({ message: { body: '', version: 2 }, attachments: [still] });
      await expect(
        memory.chat.edit(grace, project.id, general.id, words.id, 1, { body: '' }),
      ).rejects.toMatchObject({ fieldErrors: [{ code: 'body_empty' }] });
    });
  });

  describe('edit', () => {
    it('rewrites its author’s message as a new version, naming new mentions', async () => {
      await giveHandle(grace, 'grace');
      await giveHandle(alan, 'alan');
      const { general } = await opened(ada);
      const sent = await post(ada, general, 'Cut 2 is up, @grace');
      clock.advance({ minutes: 1 });

      const { message } = await memory.chat.edit(ada, project.id, general.id, sent.id, 1, {
        body: 'Cut 2 is up, @grace and @alan',
      });

      expect(message).toEqual({
        ...sent,
        body: 'Cut 2 is up, @grace and @alan',
        mentions: [grace.userId, alan.userId],
        editedAt: clock.now(),
        version: 2,
      });
      expect(events().at(-1)).toEqual({
        type: 'message.edited',
        actorId: ada.userId,
        audience: { kind: 'members' },
        payload: expect.objectContaining({
          messageId: sent.id,
          mentions: [grace.userId, alan.userId],
          newMentions: [alan.userId],
        }) as object,
      });
    });

    it('changes nothing for the same words', async () => {
      const { general } = await opened(ada);
      const sent = await post(ada, general, 'Cut 2 is up');

      const { message } = await memory.chat.edit(ada, project.id, general.id, sent.id, 1, {
        body: ' Cut 2 is up ',
      });

      expect(message).toEqual(sent);
      expect(events().map(({ type }) => type)).toEqual(['message.posted']);
    });

    it('refuses anyone but the author, owners included', async () => {
      const { general } = await opened(ada);
      const sent = await post(grace, general, 'Cut 2 is up');
      for (const actor of [ada, alan]) {
        await expect(
          memory.chat.edit(actor, project.id, general.id, sent.id, 1, { body: 'Cut 3' }),
        ).rejects.toMatchObject({ code: 'not_allowed' });
      }
    });

    it('refuses a stale version and a deleted message', async () => {
      const { general } = await opened(ada);
      const sent = await post(grace, general, 'Cut 2 is up');
      await memory.chat.edit(grace, project.id, general.id, sent.id, 1, { body: 'Cut 3 is up' });

      await expect(
        memory.chat.edit(grace, project.id, general.id, sent.id, 1, { body: 'Cut 4 is up' }),
      ).rejects.toMatchObject({ code: 'stale_version', details: { currentVersion: 2 } });

      await memory.chat.delete(grace, project.id, general.id, sent.id);
      await expect(
        memory.chat.edit(grace, project.id, general.id, sent.id, 3, { body: 'Back again' }),
      ).rejects.toMatchObject({ code: 'message_deleted' });
    });

    it('refuses a message that is not in the channel', async () => {
      const { general, lane } = await opened(ada);
      const sent = await post(ada, lane, 'Note to self');
      for (const messageId of [sent.id, randomUUID(), 'not-an-id']) {
        await expect(
          memory.chat.edit(ada, project.id, general.id, messageId, 1, { body: 'Edited' }),
        ).rejects.toMatchObject({ code: 'message_not_found' });
      }
    });
  });

  describe('delete', () => {
    it("removes its author's words, once", async () => {
      const { general } = await opened(ada);
      const sent = await post(grace, general, 'Wrong channel, sorry');
      clock.advance({ minutes: 1 });

      await memory.chat.delete(grace, project.id, general.id, sent.id);
      await memory.chat.delete(grace, project.id, general.id, sent.id);

      const [view] = (await memory.chat.messages(alan, project.id, general.id)).items;
      expect(view?.message).toEqual({
        ...sent,
        body: '',
        deletedAt: clock.now(),
        deletedBy: grace.userId,
        version: 2,
      });
      expect(view?.author).toMatchObject({ id: grace.userId });
      expect(events().map(({ type }) => type)).toEqual(['message.posted', 'message.deleted']);
      expect(events().at(-1)?.payload).toMatchObject({ messageId: sent.id, mentions: [] });
    });

    it("lets owners moderate the project's channel and task threads", async () => {
      const { general } = await opened(ada);
      const thread = await threadOf(trailer);
      for (const channel of [general, thread]) {
        const sent = await post(grace, channel, 'Off topic');
        await memory.chat.delete(ada, project.id, channel.id, sent.id);
        const [view] = (await memory.chat.messages(grace, project.id, channel.id)).items;
        expect(view?.message).toMatchObject({ body: '', deletedBy: ada.userId });
      }
    });

    it("refuses members someone else's message", async () => {
      const { general } = await opened(ada);
      const sent = await post(grace, general, 'Cut 2 is up');
      await expect(memory.chat.delete(alan, project.id, general.id, sent.id)).rejects.toMatchObject(
        { code: 'not_allowed' },
      );
      expect(await bodies(alan, general)).toEqual(['Cut 2 is up']);
    });
  });

  it("removes a task's thread with the task", async () => {
    const thread = await threadOf(trailer);
    await post(grace, thread, 'Cut 1 is up');

    await memory.tasks.delete(grace, project.id, trailer.id);

    await expect(memory.chat.messages(ada, project.id, thread.id)).rejects.toMatchObject({
      code: 'channel_not_found',
    });
    expect(
      (await memory.chat.channels(ada, project.id)).map(({ channel }) => channel.kind),
    ).toEqual(['project', 'lane']);
  });
});
