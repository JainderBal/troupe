import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Channel, Message } from '../../src/domain/chat.js';
import { NotFound } from '../../src/domain/errors.js';
import type { Membership } from '../../src/domain/projects.js';
import type { ReadMarker } from '../../src/domain/reads.js';
import type { ChatRepository } from '../../src/repositories/chat.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import type { ReadRepository } from '../../src/repositories/reads.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

/** Task numbers (#28), unique in each project as Postgres requires. */
let taskNumbers = 0;

export interface ReadHarness {
  readonly reads: ReadRepository;
  /** For the people, projects, members, tasks, channels and messages that markers point at. */
  readonly users: UserRepository;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly tasks: TaskRepository;
  readonly chat: ChatRepository;
}

/** The contract every read store passes. `create` returns an empty store for each test. */
export function readContract(name: string, create: () => Promise<ReadHarness>): void {
  describe(`ReadRepository contract (${name})`, () => {
    let store: ReadHarness;
    let reads: ReadRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    let sequence = 0;
    let ada: string;
    let grace: string;
    let projectId: string;

    beforeEach(async () => {
      store = await create();
      ({ reads } = store);
      [ada, grace] = [await user(), await user()];
      projectId = await project();
      await member(projectId, ada);
      await member(projectId, grace);
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    function minutes(count: number): Date {
      return new Date(at.getTime() + count * 60_000);
    }

    async function user(): Promise<string> {
      const id = randomUUID();
      await store.users.provision({
        id,
        clerkUserId: `user_${id}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return id;
    }

    async function project(): Promise<string> {
      const id = nextId();
      await store.projects.insert({
        id,
        title: 'Spring launch',
        description: null,
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'Europe/London',
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return id;
    }

    async function member(
      inProject: string,
      userId: string,
      joinedAt = at,
      role: Membership['role'] = 'member',
    ): Promise<Membership> {
      const membership: Membership = {
        id: nextId(),
        projectId: inProject,
        userId,
        role,
        roleId: null,
        refCode: `RD${String(sequence).padStart(6, '2')}`,
        showOnPage: false,
        joinedAt,
        leftAt: null,
      };
      await store.memberships.insert(membership);
      return membership;
    }

    async function task(inProject = projectId): Promise<string> {
      const id = nextId();
      await store.tasks.insert({
        id,
        projectId: inProject,
        number: (taskNumbers += 1),
        title: 'Edit the trailer',
        description: null,
        kind: 'work',
        assigneeId: null,
        dueDate: null,
        status: 'todo',
        blockedReason: null,
        doneAt: null,
        priority: 'normal',
        labels: [],
        rank: 'i',
        deliverableKey: null,
        requiresReview: false,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return id;
    }

    function channel(overrides: Partial<Channel> = {}): Promise<Channel> {
      return store.chat.ensureChannel({
        id: nextId(),
        projectId,
        kind: 'project',
        taskId: null,
        ownerId: null,
        createdAt: at,
        lastMessageAt: null,
        ...overrides,
      });
    }

    /** Grace typing in the web app, unless `overrides` say otherwise. */
    async function post(
      target: Channel,
      minute: number,
      overrides: Partial<Message> = {},
    ): Promise<Message> {
      const message: Message = {
        id: nextId(),
        projectId: target.projectId,
        channelId: target.id,
        authorId: grace,
        body: 'First cut is up',
        mentions: [],
        assetIds: [],
        via: 'web',
        createdAt: minutes(minute),
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        version: 1,
        ...overrides,
      };
      await store.chat.insertMessage(message);
      return message;
    }

    function readTo(message: Message, userId = ada, updatedAt = minutes(60)): ReadMarker {
      return {
        userId,
        projectId: message.projectId,
        channelId: message.channelId,
        lastReadMessageId: message.id,
        lastReadMessageAt: message.createdAt,
        updatedAt,
      };
    }

    describe('markers', () => {
      it('has none until the member reads, then stands where they read to', async () => {
        const general = await channel();
        const first = await post(general, 1);

        expect(await reads.get(ada, general.id)).toBeNull();
        expect(await reads.advance(readTo(first))).toEqual(readTo(first));
        expect(await reads.get(ada, general.id)).toEqual(readTo(first));
        expect(await reads.get(grace, general.id)).toBeNull();
      });

      it('moves only forward, by time and then by id', async () => {
        const general = await channel();
        const first = await post(general, 1);
        const second = await post(general, 2);
        const tied = await post(general, 2);
        await reads.advance(readTo(second));

        // Back to an earlier message, or the same one again: the marker stays as it was.
        expect(await reads.advance(readTo(first, ada, minutes(70)))).toEqual(readTo(second));
        expect(await reads.advance(readTo(second, ada, minutes(75)))).toEqual(readTo(second));
        // On to a message at the same time with a later id: it moves.
        const latest = readTo(tied, ada, minutes(80));
        expect(await reads.advance(latest)).toEqual(latest);
        expect(await reads.advance(readTo(second, ada, minutes(90)))).toEqual(latest);
        expect(await reads.get(ada, general.id)).toEqual(latest);
      });

      it('refuses a channel that went with its task', async () => {
        const taskId = await task();
        const thread = await channel({ kind: 'task', taskId });
        const reply = await post(thread, 1);
        await store.tasks.delete(projectId, taskId);

        await expect(reads.advance(readTo(reply))).rejects.toThrow(NotFound);
        await expect(reads.advance(readTo(reply))).rejects.toMatchObject({
          code: 'channel_not_found',
        });
      });

      it('go with their channel, and with their project', async () => {
        const general = await channel();
        const taskId = await task();
        const thread = await channel({ kind: 'task', taskId });
        await reads.advance(readTo(await post(general, 1)));
        await reads.advance(readTo(await post(thread, 1)));

        await store.tasks.delete(projectId, taskId);
        expect(await reads.get(ada, thread.id)).toBeNull();
        expect(await reads.get(ada, general.id)).not.toBeNull();
        await store.projects.delete(projectId);
        expect(await reads.get(ada, general.id)).toBeNull();
      });
    });

    describe('advanceAll', () => {
      it('reads every channel the member sees in the project up to its latest message', async () => {
        const general = await channel();
        const thread = await channel({ kind: 'task', taskId: await task() });
        const quiet = await channel({ kind: 'task', taskId: await task() });
        const lane = await channel({ kind: 'lane', ownerId: ada });
        const gracesLane = await channel({ kind: 'lane', ownerId: grace });
        const elsewhere = await project();
        await member(elsewhere, ada);
        const elsewhereGeneral = await channel({ projectId: elsewhere });
        await post(general, 1);
        const latest = await post(general, 3, {
          body: '',
          deletedAt: minutes(4),
          deletedBy: grace,
        });
        const reply = await post(thread, 2);
        const note = await post(lane, 2, { authorId: ada, via: 'claude_code' });
        await post(gracesLane, 2);
        await post(elsewhereGeneral, 2);
        await reads.advance(readTo(reply, ada, minutes(30)));

        // The project's channel and the lane move; the thread is read already.
        expect(await reads.advanceAll(projectId, ada, minutes(60))).toBe(2);
        expect(await reads.get(ada, general.id)).toEqual(readTo(latest));
        expect(await reads.get(ada, thread.id)).toEqual(readTo(reply, ada, minutes(30)));
        expect(await reads.get(ada, lane.id)).toEqual(readTo(note));
        expect(await reads.get(ada, quiet.id)).toBeNull();
        expect(await reads.get(ada, gracesLane.id)).toBeNull();
        expect(await reads.get(ada, elsewhereGeneral.id)).toBeNull();
        expect(await reads.advanceAll(projectId, ada, minutes(61))).toBe(0);
      });
    });

    describe('unreadCounts', () => {
      it("counts others' messages after the marker, and those that mention the member", async () => {
        const general = await channel();
        const first = await post(general, 1);
        await post(general, 2, { mentions: [ada] });
        await post(general, 3, { authorId: null, via: 'system' });
        await post(general, 4, { authorId: ada, via: 'claude_code', mentions: [grace] });
        // Never unread for Ada: what she typed, and what was deleted.
        await post(general, 5, { authorId: ada });
        await post(general, 6, { body: '', deletedAt: minutes(7), deletedBy: grace });
        const row = { projectId, channelId: general.id, kind: 'project', taskId: null };

        expect(await reads.unreadCounts(ada)).toEqual([{ ...row, unread: 4, mentions: 1 }]);
        await reads.advance(readTo(first));
        expect(await reads.unreadCounts(ada)).toEqual([{ ...row, unread: 3, mentions: 1 }]);
        // Grace: the system message, Ada's Claude Code naming her, and what Ada typed.
        expect(await reads.unreadCounts(grace)).toEqual([{ ...row, unread: 3, mentions: 1 }]);
        await reads.advance(readTo(await post(general, 8), ada));
        expect(await reads.unreadCounts(ada)).toEqual([]);
      });

      it('lists the channels the member sees in projects they are in now, in order', async () => {
        const taskId = await task();
        const thread = await channel({ kind: 'task', taskId });
        const general = await channel();
        const lane = await channel({ kind: 'lane', ownerId: ada });
        const gracesLane = await channel({ kind: 'lane', ownerId: grace });
        await channel({ kind: 'task', taskId: await task() });
        for (const target of [thread, general, gracesLane]) await post(target, 1);
        await post(lane, 1, { authorId: ada, via: 'claude_code' });
        // A project Ada left, and one she joined after some talk.
        const left = await project();
        const membership = await member(left, ada);
        await post(await channel({ projectId: left }), 1);
        await store.memberships.update({ ...membership, leftAt: minutes(2) });
        const joined = await project();
        await member(joined, ada, minutes(5));
        const joinedGeneral = await channel({ projectId: joined });
        await post(joinedGeneral, 4);
        await post(joinedGeneral, 6);
        // And one she was picked for and is still joining (#94): its chat isn't hers to read yet.
        const picked = await project();
        await member(picked, ada, at, 'joining');
        await post(await channel({ projectId: picked }), 1);

        expect(await reads.unreadCounts(ada)).toEqual([
          {
            projectId,
            channelId: general.id,
            kind: 'project',
            taskId: null,
            unread: 1,
            mentions: 0,
          },
          { projectId, channelId: lane.id, kind: 'lane', taskId: null, unread: 1, mentions: 0 },
          { projectId, channelId: thread.id, kind: 'task', taskId, unread: 1, mentions: 0 },
          {
            projectId: joined,
            channelId: joinedGeneral.id,
            kind: 'project',
            taskId: null,
            unread: 1,
            mentions: 0,
          },
        ]);
      });
    });
  });
}
