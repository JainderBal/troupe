import { beforeEach, describe, expect, it } from 'vitest';
import type { Channel, Message } from '../domain/chat.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('ReadService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  /** Not in it. */
  let linus: Actor;
  let project: Project;
  let general: Channel;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    general = await channelOf(ada);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** The project's channel, or the actor's lane. */
  async function channelOf(actor: Actor, kind: 'project' | 'lane' = 'project'): Promise<Channel> {
    const [channel, lane] = await memory.chat.channels(actor, project.id);
    return (kind === 'project' ? channel : lane)!.channel;
  }

  async function post(actor: Actor, channel: Channel, body = 'Cut is up'): Promise<Message> {
    clock.advance({ minutes: 1 });
    return (await memory.chat.post(actor, project.id, channel.id, { body })).message;
  }

  /** What the actor's own Claude Code writes: unread for them, until they read it. */
  async function byClaudeCode(actor: Actor, channel: Channel): Promise<void> {
    clock.advance({ minutes: 1 });
    // Written directly: the chat tools that let it post come with #29.
    await memory.chatRepository.insertMessage({
      id: memory.ids.next(),
      projectId: project.id,
      channelId: channel.id,
      authorId: actor.userId,
      body: 'Rendered the cut',
      mentions: [],
      assetIds: [],
      via: 'claude_code',
      createdAt: clock.now(),
      editedAt: null,
      deletedAt: null,
      deletedBy: null,
      version: 1,
    });
  }

  async function unread(actor: Actor): Promise<number> {
    return (await memory.reads.unread(actor)).unread;
  }

  describe('markRead', () => {
    it("reads up to the channel's latest message, or the one named", async () => {
      const first = await post(grace, general);
      const second = await post(grace, general);
      expect(await unread(ada)).toBe(2);

      const partly = await memory.reads.markRead(ada, project.id, general.id, {
        messageId: first.id,
      });
      expect(partly).toEqual({
        channelId: general.id,
        marker: expect.objectContaining({ lastReadMessageId: first.id }) as object,
      });
      expect(await unread(ada)).toBe(1);
      clock.advance({ minutes: 5 });
      const all = await memory.reads.markRead(ada, project.id, general.id);
      expect(all.marker).toEqual({
        userId: ada.userId,
        projectId: project.id,
        channelId: general.id,
        lastReadMessageId: second.id,
        lastReadMessageAt: second.createdAt,
        updatedAt: clock.now(),
      });
      expect(await unread(ada)).toBe(0);
      // A new message is unread again.
      await post(grace, general);
      expect(await unread(ada)).toBe(1);
    });

    it('never moves back, so an old tab does not unread what was read since', async () => {
      const first = await post(grace, general);
      await post(grace, general);
      const read = await memory.reads.markRead(ada, project.id, general.id);

      const stale = await memory.reads.markRead(ada, project.id, general.id, {
        messageId: first.id,
      });
      expect(stale).toEqual(read);
      expect(await unread(ada)).toBe(0);
    });

    it('reads a deleted message, and a channel nobody has written in leaves no marker', async () => {
      const said = await post(grace, general);
      await memory.chat.delete(grace, project.id, general.id, said.id);
      const lane = await channelOf(ada, 'lane');

      expect(await memory.reads.markRead(ada, project.id, lane.id)).toEqual({
        channelId: lane.id,
        marker: null,
      });
      const read = await memory.reads.markRead(ada, project.id, general.id, {
        messageId: said.id,
      });
      expect(read.marker?.lastReadMessageId).toBe(said.id);
    });

    it("refuses someone else's lane, messages of other channels, and unknown ones", async () => {
      const gracesLane = await channelOf(grace, 'lane');
      const note = await post(grace, gracesLane);
      const missing = { code: 'channel_not_found' };

      await expect(memory.reads.markRead(ada, project.id, gracesLane.id)).rejects.toMatchObject(
        missing,
      );
      await expect(memory.reads.markRead(ada, project.id, 'not-a-uuid')).rejects.toMatchObject(
        missing,
      );
      for (const messageId of [note.id, 'not-a-uuid']) {
        await expect(
          memory.reads.markRead(ada, project.id, general.id, { messageId }),
        ).rejects.toMatchObject({ code: 'message_not_found' });
      }
    });

    it("leaves marking to the person: their Claude Code reads but doesn't mark", async () => {
      await post(grace, general);

      await expect(memory.reads.markRead(agent(ada), project.id, general.id)).rejects.toMatchObject(
        { code: 'agent_not_allowed' },
      );
      await expect(memory.reads.markAllRead(agent(ada), project.id)).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      expect(await memory.reads.unread(agent(ada))).toEqual(await memory.reads.unread(ada));
      expect(await unread(ada)).toBe(1);
    });

    it('refuses people outside the project, and reads on once it is done', async () => {
      await post(grace, general);
      await expect(memory.reads.markRead(linus, project.id, general.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await expect(memory.reads.markAllRead(linus, project.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });

      const current = await memory.projectRepository.get(project.id);
      await memory.projectRepository.update({ ...current!, status: 'done' });
      await memory.reads.markRead(ada, project.id, general.id);
      expect(await unread(ada)).toBe(0);
    });

    it('records nothing', async () => {
      await post(grace, general);
      const before = identity.store.table<OutboxEvent>('outbox_events').size;

      await memory.reads.markRead(ada, project.id, general.id);
      await memory.reads.markAllRead(ada, project.id);
      expect(identity.store.table<OutboxEvent>('outbox_events').size).toBe(before);
    });
  });

  describe('markAllRead', () => {
    it('reads every channel the member sees in the project', async () => {
      const [trailer, poster] = [
        await memory.tasks.create(grace, project.id, { title: 'Edit the trailer' }),
        await memory.tasks.create(grace, project.id, { title: 'Design the poster' }),
      ];
      for (const task of [trailer, poster]) {
        const [thread] = await memory.chat.channels(grace, project.id, { taskId: task.id });
        await post(grace, thread!.channel);
      }
      await post(grace, general);
      await byClaudeCode(ada, await channelOf(ada, 'lane'));
      await byClaudeCode(grace, await channelOf(grace, 'lane'));
      expect(await unread(ada)).toBe(4);
      expect(await unread(grace)).toBe(1);

      expect(await memory.reads.markAllRead(ada, project.id)).toBe(4);
      expect(await unread(ada)).toBe(0);
      expect(await memory.reads.markAllRead(ada, project.id)).toBe(0);
      // Grace's lane is hers: Ada's reading leaves it, and Grace's unread, as they were.
      expect(await unread(grace)).toBe(1);
    });
  });

  describe('unread', () => {
    it('sums what is unread by project and channel, with the mentions', async () => {
      const profile = await identity.users.get(ada.userId);
      await identity.profiles.updateProfile(ada, profile!.version, { handle: 'ada' });
      await post(grace, general, 'Ready for you, @ada');
      await post(grace, general);
      // What Ada typed herself is never unread for her.
      await post(ada, general);
      const elsewhere = (await memory.projects.create(grace, { title: 'Summer tour' })).project;
      await addMember(memory, elsewhere.id, ada.userId);
      const [tour] = await memory.chat.channels(grace, elsewhere.id);
      clock.advance({ minutes: 1 });
      await memory.chat.post(grace, elsewhere.id, tour!.channel.id, { body: 'Dates are in' });

      const summary = await memory.reads.unread(ada);
      const byId = Object.fromEntries(summary.projects.map((entry) => [entry.projectId, entry]));
      expect(summary).toMatchObject({ unread: 3, mentions: 1 });
      expect(byId[project.id]).toMatchObject({
        unread: 2,
        mentions: 1,
        channels: [{ channelId: general.id, kind: 'project', unread: 2, mentions: 1 }],
      });
      expect(byId[elsewhere.id]).toMatchObject({ unread: 1, mentions: 0 });
      expect(await unread(linus)).toBe(0);
    });

    it('counts nothing from before the member joined', async () => {
      await post(ada, general, 'Before anyone joined');
      const alan = await signIn('alan');
      clock.advance({ minutes: 1 });
      await addMember(memory, project.id, alan.userId);

      expect(await unread(alan)).toBe(0);
      await post(ada, general, 'Welcome, Alan');
      expect(await unread(alan)).toBe(1);
    });
  });
});
