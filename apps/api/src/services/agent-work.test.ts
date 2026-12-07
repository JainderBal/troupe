import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { BRIEF_MESSAGES, MAX_FINISH_LINKS } from './agent-work.js';
import type { NewTaskInput } from './tasks.js';

describe('AgentWorkService', () => {
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns both projects. */
  let ada: Actor;
  /** In both. */
  let grace: Actor;
  /** In the spring one only. */
  let alan: Actor;
  /** In neither. */
  let linus: Actor;
  let spring: Project;
  let summer: Project;

  beforeEach(async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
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
    ({ project: spring } = await memory.projects.create(ada, {
      title: 'Spring launch',
      story: 'A short film for the spring drop.',
    }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    await addMember(memory, spring.id, alan.userId);
    await addMember(memory, summer.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** The person's own Claude Code; limited to one project when given one. */
  function agent(actor: Actor, projectId?: string): Actor {
    return projectId === undefined
      ? { ...actor, via: 'claude_code' }
      : { ...actor, via: 'claude_code', projectId };
  }

  /** Grace's task in a project, assigned to her unless said otherwise. */
  function create(input: Partial<NewTaskInput> = {}, projectId = spring.id): Promise<Task> {
    return memory.tasks.create(grace, projectId, {
      title: 'Cut the trailer',
      assigneeId: grace.userId,
      ...input,
    });
  }

  async function current(task: Task): Promise<Task> {
    const found = await memory.taskRepository.get(task.projectId, task.id);
    if (found === null) throw new Error('the task is gone');
    return found;
  }

  async function thread(task: Task): Promise<string[]> {
    const [channel] = await memory.chat.channels(ada, task.projectId, { taskId: task.id });
    const page = await memory.chat.messages(ada, task.projectId, channel!.channel.id, {
      limit: 100,
    });
    return page.items.map(({ message }) => message.body).reverse();
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, payload }) => ({ actorId, via, payload }));
  }

  describe('resolve', () => {
    it('finds a task by its reference among the projects its person is in', async () => {
      const task = await create();
      for (const taskRef of ['T-1', 't-1', 'T1', ' T-1 ']) {
        expect(await memory.agentWork.resolve(agent(grace), { taskRef })).toEqual(task);
      }
      // Anyone in the project may read it.
      expect(await memory.agentWork.resolve(agent(alan), { taskRef: 'T-1' })).toEqual(task);
    });

    it('asks which project when the number is in more than one', async () => {
      const inSpring = await create();
      const inSummer = await create({ title: 'Book the bus' }, summer.id);

      await expect(
        memory.agentWork.resolve(agent(grace), { taskRef: 'T-1' }),
      ).rejects.toMatchObject({
        code: 'task_ref_ambiguous',
        details: { projectIds: [spring.id, summer.id].sort() },
      });
      expect(
        await memory.agentWork.resolve(agent(grace), { taskRef: 'T-1', projectId: summer.id }),
      ).toEqual(inSummer);
      // Alan is in the spring project only, so the number is plain to him.
      expect(await memory.agentWork.resolve(agent(alan), { taskRef: 'T-1' })).toEqual(inSpring);
    });

    it("keeps to a limited token's project", async () => {
      await create();
      const inSummer = await create({ title: 'Book the bus' }, summer.id);
      const limited = agent(grace, summer.id);

      expect(await memory.agentWork.resolve(limited, { taskRef: 'T-1' })).toEqual(inSummer);
      await expect(
        memory.agentWork.resolve(limited, { taskRef: 'T-1', projectId: spring.id }),
      ).rejects.toMatchObject({ code: 'project_not_found' });
    });

    it('refuses a malformed reference, and a task out of reach', async () => {
      await create();
      for (const taskRef of ['twelve', 'T-0', 'T-', '12', 'T-1-2']) {
        await expect(memory.agentWork.resolve(agent(grace), { taskRef })).rejects.toMatchObject({
          code: 'task_ref_invalid',
        });
      }
      await expect(
        memory.agentWork.resolve(agent(grace), { taskRef: 'T-99' }),
      ).rejects.toMatchObject({
        code: 'task_not_found',
        message: 'There is no task T-99 you can see.',
      });
      await expect(
        memory.agentWork.resolve(agent(linus), { taskRef: 'T-1' }),
      ).rejects.toMatchObject({ code: 'task_not_found' });
      for (const projectId of [spring.id, 'spring']) {
        await expect(
          memory.agentWork.resolve(agent(linus), { taskRef: 'T-1', projectId }),
        ).rejects.toMatchObject({ code: 'project_not_found' });
      }
    });
  });

  describe('brief', () => {
    /**
     * Ada proposes terms with a deliverable for Grace; the others accept. Returns its key.
     */
    async function agree(): Promise<string> {
      await memory.terms.propose(ada, spring.id, {
        deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
          { userId: alan.userId, bps: 0 },
        ],
      });
      await memory.terms.accept(grace, spring.id, 1);
      await memory.terms.accept(alan, spring.id, 1);
      const agreement = await memory.agreementRepository.current(spring.id);
      return agreement!.deliverables[0]!.key;
    }

    it("brings the task, its project, its deliverable and its thread's latest", async () => {
      const key = await agree();
      const task = await create({ description: 'Ninety seconds, vertical.', deliverableKey: key });
      for (let n = 1; n <= BRIEF_MESSAGES + 1; n += 1) {
        await memory.agentWork.postUpdate(grace, { taskRef: 'T-1' }, `Note ${String(n)}`);
      }

      const brief = await memory.agentWork.brief(agent(alan), { taskRef: 'T-1' });
      expect(brief).toMatchObject({
        task: { id: task.id, description: 'Ninety seconds, vertical.' },
        project: {
          id: spring.id,
          title: 'Spring launch',
          story: 'A short film for the spring drop.',
          status: 'forming',
        },
        deliverable: { key, userId: grace.userId, description: 'Edit the launch film' },
        ops: null,
      });
      expect(brief.thread.messages.map(({ message }) => message.body)).toEqual(
        Array.from({ length: BRIEF_MESSAGES }, (_, i) => `Note ${String(i + 2)}`),
      );
    });

    it("brings an ops task's details and checklist", async () => {
      const task = await create({ title: 'Book the venue', kind: 'ops' });
      await memory.ops.setDetails(grace, spring.id, task.id, task.version, {
        category: 'venue',
        vendor: { name: 'The Loft', email: 'hello@loft.example' },
        budgetNote: 'Around 800 for the night',
      });
      await memory.ops.addItem(grace, spring.id, task.id, { text: 'Ask about the projector' });

      const brief = await memory.agentWork.brief(agent(grace), { taskRef: 'T-1' });
      expect(brief.ops).toMatchObject({
        details: {
          category: 'venue',
          vendor: { name: 'The Loft', email: 'hello@loft.example' },
          budgetNote: 'Around 800 for the night',
        },
        checklist: [{ text: 'Ask about the projector', done: false }],
      });
      expect(brief.deliverable).toBeNull();
      expect(brief.thread.messages).toEqual([]);
    });
  });

  describe('start', () => {
    it('moves the task to the top of in progress, as its person through Claude Code', async () => {
      const task = await create();
      const other = await create({ title: 'Color the trailer', status: 'in_progress' });

      const started = await memory.agentWork.start(agent(grace), { taskRef: 'T-1' });
      expect(started).toMatchObject({ id: task.id, status: 'in_progress' });
      const column = await memory.tasks.list(ada, spring.id, { status: 'in_progress' });
      expect(column.items.map(({ id }) => id)).toEqual([task.id, other.id]);
      expect(events('task.moved')).toEqual([
        {
          actorId: grace.userId,
          via: 'claude_code',
          payload: { taskId: task.id, title: 'Cut the trailer', from: 'todo', to: 'in_progress' },
        },
      ]);

      // Started already: it stays where it is.
      expect(await memory.agentWork.start(agent(grace), { taskRef: 'T-1' })).toEqual(started);
      expect(events('task.moved')).toHaveLength(1);
    });

    it("never reopens a done task, and keeps to the board's rules", async () => {
      await create({ status: 'done' });
      await expect(memory.agentWork.start(agent(grace), { taskRef: 'T-1' })).rejects.toMatchObject({
        code: 'task_done',
        message: 'T-1 is done already. Move it back first if there is more to do on it.',
      });

      // A member's agent changes only the tasks its person may: Alan's not Grace's.
      await create({ title: 'Color the trailer' });
      await expect(memory.agentWork.start(agent(alan), { taskRef: 'T-2' })).rejects.toMatchObject({
        code: 'not_allowed',
      });
      // The owner's may.
      expect(await memory.agentWork.start(agent(ada), { taskRef: 'T-2' })).toMatchObject({
        status: 'in_progress',
      });
    });
  });

  describe('setStatus', () => {
    it("moves the task by the board's rules", async () => {
      const task = await create();
      await expect(
        memory.agentWork.setStatus(agent(grace), { taskRef: 'T-1' }, 'blocked'),
      ).rejects.toMatchObject({ code: 'task_invalid' });
      const blocked = await memory.agentWork.setStatus(
        agent(grace),
        { taskRef: 'T-1' },
        'blocked',
        'Waiting for the music',
      );
      expect(blocked).toMatchObject({ status: 'blocked', blockedReason: 'Waiting for the music' });
      // As it is: nothing changes.
      expect(
        await memory.agentWork.setStatus(
          agent(grace),
          { taskRef: 'T-1' },
          'blocked',
          'Waiting for the music',
        ),
      ).toEqual(blocked);
      await expect(
        memory.agentWork.setStatus(agent(grace), { taskRef: 'T-1' }, 'in_review'),
      ).rejects.toMatchObject({ code: 'submission_required' });
      expect(
        await memory.agentWork.setStatus(agent(grace), { taskRef: 'T-1' }, 'done'),
      ).toMatchObject({ id: task.id, status: 'done', blockedReason: null });

      await create({ title: 'Edit the film', requiresReview: true });
      await expect(
        memory.agentWork.setStatus(agent(grace), { taskRef: 'T-2' }, 'done'),
      ).rejects.toMatchObject({ code: 'review_required' });
    });
  });

  describe('postUpdate', () => {
    it("posts in the task's thread, as its person through Claude Code", async () => {
      const user = await identity.users.get(ada.userId);
      await identity.profiles.updateProfile(ada, user!.version, { handle: 'ada' });
      const task = await create();
      const posted = await memory.agentWork.postUpdate(
        agent(grace),
        { taskRef: 'T-1' },
        'First cut is up, @ada',
      );

      expect(posted.task).toEqual(task);
      expect(posted.message.message).toMatchObject({
        authorId: grace.userId,
        via: 'claude_code',
        mentions: [ada.userId],
      });
      expect(await thread(task)).toEqual(['First cut is up, @ada']);
    });
  });

  describe('finish', () => {
    it('keeps the links on the task, posts the summary with them, and moves it to done', async () => {
      const task = await create({ status: 'in_progress' });
      const finished = await memory.agentWork.finish(
        agent(grace),
        { taskRef: 'T-1' },
        {
          summary: 'Trailer cut, 92 seconds.',
          links: [
            { url: 'https://drive.example.com/trailer-v1.mp4', title: 'Trailer v1' },
            { url: 'https://drive.example.com/stills/' },
          ],
        },
      );

      expect(finished.task).toMatchObject({ id: task.id, status: 'done' });
      expect(finished.needsReview).toBe(false);
      expect(finished.links.map(({ title, via }) => ({ title, via }))).toEqual([
        { title: 'Trailer v1', via: 'claude_code' },
        { title: 'drive.example.com/stills', via: 'claude_code' },
      ]);
      expect(finished.message.message.assetIds).toEqual(finished.links.map(({ id }) => id));
      expect(finished.message.attachments.map(({ id }) => id)).toEqual(
        finished.links.map(({ id }) => id),
      );
      const attached = await memory.assets.attachments(ada, spring.id, task.id);
      expect(attached.map(({ id }) => id)).toEqual(finished.links.map(({ id }) => id));
      expect(await thread(task)).toEqual(['Trailer cut, 92 seconds.']);
    });

    it('leaves a task that needs review where it is', async () => {
      const task = await create({ status: 'in_progress', requiresReview: true });
      const finished = await memory.agentWork.finish(
        agent(grace),
        { taskRef: 'T-1' },
        {
          summary: 'Ready for review.',
        },
      );

      expect(finished).toMatchObject({ needsReview: true, links: [] });
      expect(finished.task).toEqual(task);
      expect(await thread(task)).toEqual(['Ready for review.']);
    });

    it('keeps nothing when any part is refused', async () => {
      const task = await create({ status: 'in_progress' });
      await expect(
        memory.agentWork.finish(
          agent(grace),
          { taskRef: 'T-1' },
          {
            summary: 'Done.',
            links: [
              { url: 'https://drive.example.com/cut.mp4' },
              { url: 'ftp://old.example.com/' },
            ],
          },
        ),
      ).rejects.toMatchObject({ code: 'asset_invalid' });

      // Alan's agent may post in Grace's thread, but not move her task: so it posts nothing.
      await expect(
        memory.agentWork.finish(agent(alan), { taskRef: 'T-1' }, { summary: 'Done.' }),
      ).rejects.toMatchObject({ code: 'not_allowed' });

      const tooMany = Array.from({ length: MAX_FINISH_LINKS + 1 }, (_, n) => ({
        url: `https://drive.example.com/${String(n)}`,
      }));
      await expect(
        memory.agentWork.finish(
          agent(grace),
          { taskRef: 'T-1' },
          { summary: 'Done.', links: tooMany },
        ),
      ).rejects.toMatchObject({ code: 'too_many_links' });

      expect(await current(task)).toEqual(task);
      expect((await memory.assets.list(ada, spring.id)).items).toEqual([]);
      expect(await thread(task)).toEqual([]);
      expect(events('message.posted')).toEqual([]);
    });
  });
});
