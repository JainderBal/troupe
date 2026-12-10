import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Channel, Message } from '../../src/domain/chat.js';
import { NotFound } from '../../src/domain/errors.js';
import type { Task } from '../../src/domain/tasks.js';
import type { ChatRepository } from '../../src/repositories/chat.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

/** Task numbers (#28), unique in each project as Postgres requires. */
let taskNumbers = 0;

export interface ChatHarness {
  readonly chat: ChatRepository;
  /** For the projects, tasks and people that channels and messages point at. */
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
}

/** The contract every chat store passes. `create` returns an empty store for each test. */
export function chatContract(name: string, create: () => Promise<ChatHarness>): void {
  describe(`ChatRepository contract (${name})`, () => {
    let chat: ChatRepository;
    let projects: ProjectRepository;
    let tasks: TaskRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    let sequence = 0;
    let ada: string;
    let grace: string;
    let projectId: string;

    beforeEach(async () => {
      ({ chat, projects, tasks, users } = await create());
      [ada, grace] = [await user(), await user()];
      projectId = await project(ada);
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
      await users.provision({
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

    async function project(createdBy: string): Promise<string> {
      const id = nextId();
      await projects.insert({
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
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return id;
    }

    async function task(title = 'Edit the trailer', inProject = projectId): Promise<string> {
      const created: Task = {
        id: nextId(),
        projectId: inProject,
        number: (taskNumbers += 1),
        title,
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
      };
      await tasks.insert(created);
      return created.id;
    }

    function channel(overrides: Partial<Channel> = {}): Channel {
      return {
        id: nextId(),
        projectId,
        kind: 'project',
        taskId: null,
        ownerId: null,
        createdAt: at,
        lastMessageAt: null,
        ...overrides,
      };
    }

    function message(channelId: string, overrides: Partial<Message> = {}): Message {
      return {
        id: nextId(),
        projectId,
        channelId,
        authorId: ada,
        body: 'First cut is up',
        mentions: [],
        assetIds: [],
        via: 'web',
        createdAt: at,
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        version: 1,
        ...overrides,
      };
    }

    describe('channels', () => {
      it("adds the project's channel once, whoever ensures it", async () => {
        const first = await chat.ensureChannel(channel());
        const again = await chat.ensureChannel(channel({ createdAt: minutes(5) }));

        expect(again).toEqual(first);
        expect(await chat.getChannel(projectId, first.id)).toEqual(first);
        const other = await chat.ensureChannel(channel({ projectId: await project(grace) }));
        expect(other.id).not.toBe(first.id);
      });

      it('adds one lane for each member', async () => {
        const adas = await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }));
        const graces = await chat.ensureChannel(channel({ kind: 'lane', ownerId: grace }));

        expect(graces.id).not.toBe(adas.id);
        expect(await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }))).toEqual(adas);
        // The project's channel is another channel again.
        expect((await chat.ensureChannel(channel())).id).not.toBe(adas.id);
      });

      it('adds one thread for each task', async () => {
        const [trailer, poster] = [await task(), await task('Design the poster')];
        const first = await chat.ensureChannel(channel({ kind: 'task', taskId: trailer }));
        const second = await chat.ensureChannel(channel({ kind: 'task', taskId: poster }));

        expect(second.id).not.toBe(first.id);
        expect(await chat.ensureChannel(channel({ kind: 'task', taskId: trailer }))).toEqual(first);
      });

      it('finds a channel only in its own project', async () => {
        const stored = await chat.ensureChannel(channel());

        expect(await chat.getChannel(await project(ada), stored.id)).toBeNull();
        expect(await chat.getChannel(projectId, randomUUID())).toBeNull();
      });

      it('lists the task threads that have messages, the most recently posted in first', async () => {
        const [trailer, poster, venue] = [
          await task(),
          await task('Design the poster'),
          await task('Book the venue'),
        ];
        const threads: Channel[] = [];
        for (const taskId of [trailer, poster, venue]) {
          threads.push(await chat.ensureChannel(channel({ kind: 'task', taskId })));
        }
        const [trailerThread, posterThread] = threads;
        await chat.insertMessage(message(trailerThread!.id, { createdAt: minutes(1) }));
        await chat.insertMessage(message(posterThread!.id, { createdAt: minutes(2) }));
        // Talk elsewhere lists no thread: the project's channel, a lane, another project's thread.
        const general = await chat.ensureChannel(channel());
        await chat.insertMessage(message(general.id, { createdAt: minutes(3) }));
        const lane = await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }));
        await chat.insertMessage(message(lane.id, { createdAt: minutes(3) }));
        const elsewhere = await project(ada);
        const elsewhereThread = await chat.ensureChannel(
          channel({ projectId: elsewhere, kind: 'task', taskId: await task('Other', elsewhere) }),
        );
        await chat.insertMessage(
          message(elsewhereThread.id, { projectId: elsewhere, createdAt: minutes(3) }),
        );

        const listed = await chat.listTaskThreads(projectId, 10);
        expect(listed.map(({ channel, taskTitle }) => [channel.id, taskTitle])).toEqual([
          [posterThread!.id, 'Design the poster'],
          [trailerThread!.id, 'Edit the trailer'],
        ]);
        expect(listed[0]!.channel.lastMessageAt).toEqual(minutes(2));
        expect(await chat.listTaskThreads(projectId, 1)).toHaveLength(1);
      });

      it("keeps a channel's latest message time, never moving it back", async () => {
        const general = await chat.ensureChannel(channel());
        await chat.insertMessage(message(general.id, { createdAt: minutes(5) }));
        await chat.insertMessage(message(general.id, { createdAt: minutes(2) }));

        expect((await chat.getChannel(projectId, general.id))?.lastMessageAt).toEqual(minutes(5));
      });
    });

    describe('messages', () => {
      it("lists a person's messages not deleted, in every project, oldest first (#58)", async () => {
        const general = await chat.ensureChannel(channel());
        const elsewhere = await chat.ensureChannel(channel({ projectId: await project(grace) }));
        const first = message(general.id, { createdAt: minutes(1) });
        const second = message(elsewhere.id, {
          projectId: elsewhere.projectId,
          createdAt: minutes(2),
        });
        const deleted = message(general.id, { createdAt: minutes(3) });
        const graces = message(general.id, { authorId: grace, createdAt: minutes(4) });
        for (const one of [second, deleted, first, graces]) await chat.insertMessage(one);
        await chat.updateMessage({
          ...deleted,
          body: '',
          deletedAt: minutes(5),
          deletedBy: ada,
          version: 2,
        });

        expect(await chat.messagesBy(ada)).toEqual([first, second]);
        expect(await chat.messagesBy(grace)).toEqual([graces]);
        expect(await chat.messagesBy(randomUUID())).toEqual([]);
      });

      it('stores a message whole, and finds it only in its own channel', async () => {
        const general = await chat.ensureChannel(channel());
        const lane = await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }));
        const stored = message(general.id, {
          body: '**Cut 2** is up\n\n@grace, have a look',
          mentions: [grace, ada],
          assetIds: [randomUUID(), randomUUID()],
        });
        await chat.insertMessage(stored);

        expect(await chat.getMessage(general.id, stored.id)).toEqual(stored);
        expect(await chat.getMessage(lane.id, stored.id)).toBeNull();
        expect(await chat.getMessage(general.id, randomUUID())).toBeNull();
      });

      it('finds the project’s messages by id, in any of its channels (#29)', async () => {
        const general = await chat.ensureChannel(channel());
        const lane = await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }));
        const inGeneral = message(general.id);
        const inLane = message(lane.id);
        await chat.insertMessage(inGeneral);
        await chat.insertMessage(inLane);

        const found = await chat.findMessages(projectId, [inLane.id, inGeneral.id, randomUUID()]);
        expect(found.map(({ id }) => id).sort()).toEqual([inGeneral.id, inLane.id].sort());
        expect(await chat.findMessages(projectId, [])).toEqual([]);
        expect(await chat.findMessages(randomUUID(), [inGeneral.id])).toEqual([]);
      });

      it('saves an edit and a deletion', async () => {
        const general = await chat.ensureChannel(channel());
        const stored = message(general.id, { mentions: [grace], assetIds: [randomUUID()] });
        await chat.insertMessage(stored);

        const edited: Message = {
          ...stored,
          body: 'Second cut is up',
          mentions: [],
          editedAt: minutes(1),
          version: 2,
        };
        await chat.updateMessage(edited);
        expect(await chat.getMessage(general.id, stored.id)).toEqual(edited);

        const deleted: Message = {
          ...edited,
          body: '',
          assetIds: [],
          deletedAt: minutes(2),
          deletedBy: grace,
          version: 3,
        };
        await chat.updateMessage(deleted);
        expect(await chat.getMessage(general.id, stored.id)).toEqual(deleted);
      });

      it('refuses to update a message that is not in the channel', async () => {
        const general = await chat.ensureChannel(channel());
        const lane = await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }));
        const stored = message(general.id);
        await chat.insertMessage(stored);

        for (const missing of [message(general.id), { ...stored, channelId: lane.id }]) {
          await expect(chat.updateMessage(missing)).rejects.toThrow(NotFound);
        }
        expect(await chat.getMessage(general.id, stored.id)).toEqual(stored);
      });

      it("lists a channel's messages newest first, a page at a time", async () => {
        const general = await chat.ensureChannel(channel());
        const lane = await chat.ensureChannel(channel({ kind: 'lane', ownerId: ada }));
        // Inserted out of order; two share a time, so their ids decide.
        const oldest = message(general.id, { createdAt: minutes(1) });
        const [tied, tiedLater] = [
          message(general.id, { createdAt: minutes(2) }),
          message(general.id, { createdAt: minutes(2) }),
        ];
        const newest = message(general.id, { createdAt: minutes(3) });
        for (const stored of [tied, newest, oldest, tiedLater]) await chat.insertMessage(stored);
        await chat.insertMessage(message(lane.id, { createdAt: minutes(4) }));

        const ids = async (before: Message | null, limit: number) =>
          (
            await chat.listMessages(general.id, {
              before: before === null ? null : { createdAt: before.createdAt, id: before.id },
              limit,
            })
          ).map(({ id }) => id);

        // Up to `limit + 1`: the extra one says another page follows.
        expect(await ids(null, 2)).toEqual([newest.id, tiedLater.id, tied.id]);
        expect(await ids(null, 10)).toEqual([newest.id, tiedLater.id, tied.id, oldest.id]);
        expect(await ids(tiedLater, 10)).toEqual([tied.id, oldest.id]);
        expect(await ids(oldest, 10)).toEqual([]);
      });
    });

    describe('what goes with what', () => {
      it("removes a task's thread and its messages with the task", async () => {
        const [trailer, poster] = [await task(), await task('Design the poster')];
        const doomed = await chat.ensureChannel(channel({ kind: 'task', taskId: trailer }));
        const kept = await chat.ensureChannel(channel({ kind: 'task', taskId: poster }));
        const [gone, stays] = [message(doomed.id), message(kept.id)];
        await chat.insertMessage(gone);
        await chat.insertMessage(stays);

        await tasks.delete(projectId, trailer);

        expect(await chat.getChannel(projectId, doomed.id)).toBeNull();
        expect(await chat.getMessage(doomed.id, gone.id)).toBeNull();
        expect(await chat.getMessage(kept.id, stays.id)).toEqual(stays);
      });

      it('removes every channel and message with the project', async () => {
        const general = await chat.ensureChannel(channel());
        const lane = await chat.ensureChannel(channel({ kind: 'lane', ownerId: grace }));
        const thread = await chat.ensureChannel(channel({ kind: 'task', taskId: await task() }));
        const sent = [message(general.id), message(lane.id), message(thread.id)];
        for (const stored of sent) await chat.insertMessage(stored);

        await projects.delete(projectId);

        for (const stored of sent) {
          expect(await chat.getChannel(projectId, stored.channelId)).toBeNull();
          expect(await chat.getMessage(stored.channelId, stored.id)).toBeNull();
        }
      });
    });
  });
}
