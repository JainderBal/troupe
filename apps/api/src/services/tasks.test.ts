import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Task, TaskStatus } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { BoardInput, MoveInput, NewTaskInput } from './tasks.js';
import type { TaskFields } from '../domain/tasks.js';

describe('TaskService', () => {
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
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function create(actor: Actor, input: NewTaskInput, projectId = project.id): Promise<Task> {
    return memory.tasks.create(actor, projectId, input);
  }

  function update(actor: Actor, task: Task, input: TaskFields): Promise<Task> {
    return memory.tasks.update(actor, project.id, task.id, task.version, input);
  }

  function move(actor: Actor, task: Task, input: MoveInput): Promise<Task> {
    return memory.tasks.move(actor, project.id, task.id, input);
  }

  async function board(input: BoardInput = {}): Promise<string[]> {
    const page = await memory.tasks.list(ada, project.id, { limit: 100, ...input });
    return page.items.map(({ id }) => id);
  }

  function column(status: TaskStatus): Promise<string[]> {
    return board({ status });
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, payload }) => ({ type, actorId, payload }));
  }

  /**
   * Ada proposes terms with a deliverable for Grace and one for herself; the others accept.
   * Returns the key of Grace's deliverable.
   */
  async function agree(): Promise<string> {
    await memory.terms.propose(ada, project.id, {
      deliverables: [
        { userId: grace.userId, description: 'Edit the launch film' },
        { userId: ada.userId, description: 'Post the teaser' },
      ],
      split: [
        { userId: ada.userId, bps: 4_000 },
        { userId: grace.userId, bps: 4_000 },
        { userId: alan.userId, bps: 2_000 },
      ],
    });
    await memory.terms.accept(grace, project.id, 1);
    await memory.terms.accept(alan, project.id, 1);
    const agreement = await memory.agreementRepository.current(project.id);
    return agreement!.deliverables.find(({ userId }) => userId === grace.userId)!.key;
  }

  describe('create', () => {
    it('numbers tasks in each project from 1, and never gives a number twice', async () => {
      const first = await create(grace, { title: 'Cut the trailer' });
      const second = await create(grace, { title: 'Color the trailer' });
      await memory.tasks.delete(grace, project.id, second.id);
      const third = await create(ada, { title: 'Score the trailer' });
      expect([first.number, second.number, third.number]).toEqual([1, 2, 3]);

      const { project: other } = await memory.projects.create(ada, { title: 'Summer tour' });
      expect((await create(ada, { title: 'Book the venue' }, other.id)).number).toBe(1);
    });

    it('adds a task at the end of its column, and says so', async () => {
      const first = await create(grace, { title: '  Cut the trailer ' });
      expect(first).toEqual({
        id: first.id,
        projectId: project.id,
        number: 1,
        title: 'Cut the trailer',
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
        createdBy: grace.userId,
        createdAt: clock.now(),
        updatedAt: clock.now(),
        version: 1,
      });

      const errand = await create(ada, {
        title: 'Book the venue',
        kind: 'ops',
        status: 'in_progress',
        assigneeId: grace.userId,
        dueDate: '2026-03-01',
        priority: 'high',
        labels: ['Venue'],
      });
      const second = await create(ada, { title: 'Colour the film' });
      expect([errand.rank, second.rank]).toEqual(['i', 'j']);
      expect(errand).toMatchObject({ kind: 'ops', labels: ['venue'], assigneeId: grace.userId });
      expect(await memory.tasks.get(alan, project.id, first.id)).toEqual(first);

      expect(events('task.')).toEqual([
        {
          type: 'task.created',
          actorId: grace.userId,
          payload: { taskId: first.id, title: 'Cut the trailer', status: 'todo', assigneeId: null },
        },
        {
          type: 'task.created',
          actorId: ada.userId,
          payload: {
            taskId: errand.id,
            title: 'Book the venue',
            status: 'in_progress',
            assigneeId: grace.userId,
          },
        },
        {
          type: 'task.created',
          actorId: ada.userId,
          payload: {
            taskId: second.id,
            title: 'Colour the film',
            status: 'todo',
            assigneeId: null,
          },
        },
      ]);
    });

    it('starts a task blocked only with a reason, and never in review', async () => {
      await expect(create(ada, { title: 'Wait', status: 'blocked' })).rejects.toMatchObject({
        code: 'task_invalid',
        fieldErrors: [{ path: 'blockedReason', code: 'blocked_reason_required' }],
      });
      await expect(create(ada, { title: 'Wait', blockedReason: 'Venue' })).rejects.toMatchObject({
        code: 'task_invalid',
        fieldErrors: [{ path: 'blockedReason', code: 'task_not_blocked' }],
      });
      await expect(create(ada, { title: 'Wait', status: 'in_review' })).rejects.toMatchObject({
        code: 'submission_required',
      });
      await expect(
        create(ada, { title: 'Wait', status: 'done', requiresReview: true }),
      ).rejects.toMatchObject({ code: 'review_required' });
      await expect(create(ada, { title: ' ' })).rejects.toMatchObject({
        code: 'task_invalid',
        fieldErrors: [{ path: 'title', code: 'title_empty' }],
      });

      const blocked = await create(ada, {
        title: 'Wait',
        status: 'blocked',
        blockedReason: 'Venue',
      });
      const done = await create(ada, { title: 'Done already', status: 'done' });
      expect([blocked.blockedReason, done.status]).toEqual(['Venue', 'done']);
      // Done from when it was made (#31).
      expect([blocked.doneAt, done.doneAt]).toEqual([null, clock.now()]);
    });

    it('assigns tasks to current members only', async () => {
      const notMember = {
        code: 'task_invalid',
        fieldErrors: [{ path: 'assigneeId', code: 'not_a_member' }],
      };
      await expect(create(ada, { title: 'X', assigneeId: linus.userId })).rejects.toMatchObject(
        notMember,
      );
      await expect(create(ada, { title: 'X', assigneeId: 'alan' })).rejects.toMatchObject(
        notMember,
      );
      await memory.members.leave(alan, project.id);
      await expect(create(ada, { title: 'X', assigneeId: alan.userId })).rejects.toMatchObject(
        notMember,
      );
      // Someone still joining (#94) takes work once the terms that name them are agreed.
      await addMember(memory, project.id, linus.userId, 'joining');
      await expect(create(ada, { title: 'X', assigneeId: linus.userId })).rejects.toMatchObject(
        notMember,
      );
    });

    it('links a task to a deliverable of the current agreement only', async () => {
      const unknown = {
        code: 'task_invalid',
        fieldErrors: [{ path: 'deliverableKey', code: 'deliverable_unknown' }],
      };
      await expect(create(ada, { title: 'X', deliverableKey: 'film' })).rejects.toMatchObject(
        unknown,
      );
      const key = await agree();
      expect((await create(grace, { title: 'Edit', deliverableKey: key })).deliverableKey).toBe(
        key,
      );
      await expect(create(ada, { title: 'X', deliverableKey: 'film' })).rejects.toMatchObject(
        unknown,
      );
    });

    it('is for members on the web, in a project still going', async () => {
      await expect(create(linus, { title: 'X' })).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await expect(create({ ...grace, via: 'claude_code' }, { title: 'X' })).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      await memory.projectRepository.update({
        ...project,
        status: 'done',
        activatedAt: clock.now(),
        completedAt: clock.now(),
      });
      await expect(create(ada, { title: 'X' })).rejects.toMatchObject({ code: 'project_done' });
      expect(events('task.')).toEqual([]);
    });
  });

  describe('get and list', () => {
    it('finds a task only in its own project', async () => {
      const task = await create(ada, { title: 'Cut' });
      const { project: other } = await memory.projects.create(ada, { title: 'Summer tour' });
      const notFound = { code: 'task_not_found' };
      await expect(memory.tasks.get(ada, other.id, task.id)).rejects.toMatchObject(notFound);
      await expect(memory.tasks.get(ada, project.id, randomUUID())).rejects.toMatchObject(notFound);
      await expect(memory.tasks.get(ada, project.id, 'cut')).rejects.toMatchObject(notFound);
      await expect(memory.tasks.get(linus, project.id, task.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });

    it('keeps the board from someone still joining, and from their Claude Code (#94)', async () => {
      const task = await create(ada, { title: 'Cut' });
      await addMember(memory, project.id, linus.userId, 'joining');
      const agent = { ...linus, via: 'claude_code' as const };
      for (const reader of [linus, agent]) {
        const refused = { code: 'not_allowed', details: { action: 'workspace.read' } };
        await expect(memory.tasks.get(reader, project.id, task.id)).rejects.toMatchObject(refused);
        await expect(memory.tasks.list(reader, project.id)).rejects.toMatchObject(refused);
        await expect(memory.tasks.lane(reader, project.id)).rejects.toMatchObject(refused);
      }
    });

    it('lists the board in rank order, filtered, a page at a time', async () => {
      const cut = await create(ada, {
        title: 'Cut',
        assigneeId: grace.userId,
        labels: ['edit'],
        dueDate: '2026-03-01',
      });
      const venue = await create(ada, {
        title: 'Venue',
        status: 'in_progress',
        kind: 'ops',
        assigneeId: alan.userId,
        dueDate: '2026-04-01',
      });
      const colour = await create(ada, { title: 'Colour', labels: ['Edit'] });
      const poster = await create(ada, { title: 'Poster', status: 'done' });

      // Rank first, then id: the first task of each column shares rank "i".
      expect(await board()).toEqual([cut.id, venue.id, poster.id, colour.id]);
      expect(await column('todo')).toEqual([cut.id, colour.id]);
      expect(await board({ assigneeId: grace.userId })).toEqual([cut.id]);
      expect(await board({ assigneeId: 'none' })).toEqual([poster.id, colour.id]);
      expect(await board({ kind: 'ops' })).toEqual([venue.id]);
      expect(await board({ label: ' EDIT ' })).toEqual([cut.id, colour.id]);
      expect(await board({ dueBefore: '2026-03-02' })).toEqual([cut.id]);

      const first = await memory.tasks.list(grace, project.id, { limit: 2 });
      expect(first.items.map(({ id }) => id)).toEqual([cut.id, venue.id]);
      const second = await memory.tasks.list(grace, project.id, {
        limit: 2,
        cursor: first.nextCursor,
      });
      expect(second.items.map(({ id }) => id)).toEqual([poster.id, colour.id]);
      expect(second.nextCursor).toBeNull();
    });

    it.each([
      [{ assigneeId: 'grace' }, 'invalid_filter'],
      [{ label: '  ' }, 'invalid_filter'],
      [{ dueBefore: '2026-13-01' }, 'invalid_filter'],
      [{ cursor: encodeCursor(['I', randomUUID()]) }, 'invalid_cursor'],
      [{ cursor: encodeCursor(['i', 'grace']) }, 'invalid_cursor'],
      [{ cursor: encodeCursor(['i']) }, 'invalid_cursor'],
    ])('refuses the query %j', async (input, code) => {
      await expect(memory.tasks.list(ada, project.id, input)).rejects.toMatchObject({ code });
    });
  });

  describe('update', () => {
    it('changes what differs, against the version last loaded, and says what', async () => {
      const task = await create(grace, { title: 'Cut the trailer' });
      clock.advance({ minutes: 5 });
      const updated = await update(grace, task, {
        title: 'Cut the teaser',
        description: 'First pass',
        assigneeId: alan.userId,
        priority: 'urgent',
        labels: ['Edit'],
        kind: 'work',
      });
      expect(updated).toEqual({
        ...task,
        title: 'Cut the teaser',
        description: 'First pass',
        assigneeId: alan.userId,
        priority: 'urgent',
        labels: ['edit'],
        updatedAt: clock.now(),
        version: 2,
      });
      expect(events('task.updated')).toEqual([
        {
          type: 'task.updated',
          actorId: grace.userId,
          payload: {
            taskId: task.id,
            title: 'Cut the teaser',
            fields: ['title', 'description', 'assigneeId', 'priority', 'labels'],
            assigneeId: alan.userId,
          },
        },
      ]);

      await expect(update(grace, task, { title: 'Again' })).rejects.toMatchObject({
        code: 'stale_version',
        details: { currentVersion: 2 },
      });
      // Nothing that differs: no new version, nothing to say.
      expect(await update(ada, updated, { title: 'Cut the teaser', labels: ['edit'] })).toEqual(
        updated,
      );
      expect(events('task.updated')).toHaveLength(1);
    });

    it('lets members change the tasks they made or hold, and owners any', async () => {
      const adas = await create(ada, { title: 'Venue' });
      await expect(update(grace, adas, { title: 'Mine now' })).rejects.toMatchObject({
        code: 'not_allowed',
      });
      const assigned = await update(ada, adas, { assigneeId: grace.userId });
      const renamed = await update(grace, assigned, { title: 'Book the venue' });
      expect(renamed.title).toBe('Book the venue');

      const graces = await create(grace, { title: 'Cut' });
      expect((await update(ada, graces, { title: 'Cut it' })).title).toBe('Cut it');
      await expect(update(alan, graces, { title: 'Alan’s' })).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(update(linus, graces, { title: 'Linus’s' })).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });

    it('leaves lifting a task’s review to owners', async () => {
      const task = await create(grace, { title: 'Film', requiresReview: true });
      await expect(update(grace, task, { requiresReview: false })).rejects.toMatchObject({
        code: 'not_allowed',
      });
      const lifted = await update(ada, task, { requiresReview: false });
      expect((await update(grace, lifted, { requiresReview: true })).requiresReview).toBe(true);
    });

    it('checks the assignee, deliverable and reason it changes', async () => {
      const task = await create(ada, { title: 'Cut' });
      await expect(update(ada, task, { assigneeId: linus.userId })).rejects.toMatchObject({
        fieldErrors: [{ path: 'assigneeId', code: 'not_a_member' }],
      });
      await expect(update(ada, task, { deliverableKey: 'film' })).rejects.toMatchObject({
        fieldErrors: [{ path: 'deliverableKey', code: 'deliverable_unknown' }],
      });
      await expect(update(ada, task, { blockedReason: 'Venue' })).rejects.toMatchObject({
        code: 'task_not_blocked',
      });
      await expect(update(ada, task, { title: '' })).rejects.toMatchObject({
        fieldErrors: [{ path: 'title', code: 'title_empty' }],
      });
      const blocked = await move(ada, task, {
        status: 'blocked',
        afterId: null,
        blockedReason: 'Venue',
      });
      expect((await update(ada, blocked, { blockedReason: 'Footage' })).blockedReason).toBe(
        'Footage',
      );
    });
  });

  describe('move', () => {
    it('moves a task to another column, after a task or first, and says so', async () => {
      const cut = await create(grace, { title: 'Cut' });
      const colour = await create(grace, { title: 'Colour' });
      const venue = await create(ada, { title: 'Venue', status: 'in_progress' });
      clock.advance({ minutes: 5 });

      const moved = await move(grace, cut, { status: 'in_progress', afterId: venue.id });
      expect(moved).toEqual({
        ...cut,
        status: 'in_progress',
        rank: 'j',
        updatedAt: clock.now(),
        version: 2,
      });
      await move(grace, colour, { status: 'in_progress', afterId: null });
      expect(await column('in_progress')).toEqual([colour.id, venue.id, cut.id]);
      expect(await column('todo')).toEqual([]);
      expect(events('task.moved')).toEqual([
        {
          type: 'task.moved',
          actorId: grace.userId,
          payload: { taskId: cut.id, title: 'Cut', from: 'todo', to: 'in_progress' },
        },
        {
          type: 'task.moved',
          actorId: grace.userId,
          payload: { taskId: colour.id, title: 'Colour', from: 'todo', to: 'in_progress' },
        },
      ]);
      // Done from the move into done (#31).
      clock.advance({ minutes: 5 });
      expect((await move(grace, moved, { status: 'done', afterId: null })).doneAt).toEqual(
        clock.now(),
      );
    });

    it('reorders a column quietly, and leaves a task already in place alone', async () => {
      const cut = await create(ada, { title: 'Cut' });
      const colour = await create(ada, { title: 'Colour' });
      const poster = await create(ada, { title: 'Poster' });

      const reordered = await move(ada, poster, { status: 'todo', afterId: cut.id });
      expect(await column('todo')).toEqual([cut.id, poster.id, colour.id]);
      expect(events('task.reordered')).toEqual([
        {
          type: 'task.reordered',
          actorId: ada.userId,
          payload: { taskId: poster.id, status: 'todo' },
        },
      ]);
      expect(await move(ada, reordered, { status: 'todo', afterId: cut.id })).toEqual(reordered);
      expect(await move(ada, cut, { status: 'todo', afterId: null })).toEqual(cut);
      expect(events('task.reordered')).toHaveLength(1);

      await memory.relayActivity();
      const feed = await memory.activity.list(ada, project.id);
      expect(feed.items.map(({ activity }) => activity.type)).not.toContain('task.reordered');
    });

    it('blocks a task with a reason, keeps it while blocked, and drops it after', async () => {
      const cut = await create(grace, { title: 'Cut' });
      for (const blockedReason of [undefined, null, ' ']) {
        await expect(
          move(grace, cut, { status: 'blocked', afterId: null, blockedReason }),
        ).rejects.toMatchObject({
          code: 'task_invalid',
          fieldErrors: [{ path: 'blockedReason', code: 'blocked_reason_required' }],
        });
      }
      const blocked = await move(grace, cut, {
        status: 'blocked',
        afterId: null,
        blockedReason: ' Waiting on footage ',
      });
      expect(blocked.blockedReason).toBe('Waiting on footage');

      const venue = await create(ada, {
        title: 'Venue',
        status: 'blocked',
        blockedReason: 'Venue',
      });
      const kept = await move(grace, blocked, { status: 'blocked', afterId: venue.id });
      expect(kept.blockedReason).toBe('Waiting on footage');
      expect(await column('blocked')).toEqual([venue.id, cut.id]);
      const reasoned = await move(grace, kept, {
        status: 'blocked',
        afterId: venue.id,
        blockedReason: 'Footage is late',
      });
      expect([reasoned.rank, reasoned.blockedReason]).toEqual([kept.rank, 'Footage is late']);

      const unblocked = await move(grace, reasoned, {
        status: 'in_progress',
        afterId: null,
        blockedReason: 'Not kept',
      });
      expect(unblocked.blockedReason).toBeNull();
    });

    it('leaves review to submissions', async () => {
      const film = await create(grace, { title: 'Film', requiresReview: true });
      await expect(move(grace, film, { status: 'done', afterId: null })).rejects.toMatchObject({
        code: 'review_required',
      });
      await expect(move(ada, film, { status: 'in_review', afterId: null })).rejects.toMatchObject({
        code: 'submission_required',
      });
      // As a submission will put it (#33).
      const inReview: Task = { ...film, status: 'in_review', version: 2 };
      await memory.taskRepository.update(inReview);
      await expect(move(ada, inReview, { status: 'todo', afterId: null })).rejects.toMatchObject({
        code: 'task_in_review',
      });
      expect(await move(ada, inReview, { status: 'in_review', afterId: null })).toEqual(inReview);
    });

    it('puts a task only after another task in the column it goes to', async () => {
      const cut = await create(ada, { title: 'Cut' });
      const venue = await create(ada, { title: 'Venue', status: 'in_progress' });
      for (const afterId of [venue.id, cut.id, randomUUID(), 'venue']) {
        await expect(move(ada, cut, { status: 'todo', afterId })).rejects.toMatchObject({
          code: 'task_invalid',
          fieldErrors: [{ path: 'afterId', code: 'position_invalid' }],
        });
      }
    });

    it('lets members move only the tasks they made or hold', async () => {
      const venue = await create(ada, { title: 'Venue' });
      await expect(move(grace, venue, { status: 'done', afterId: null })).rejects.toMatchObject({
        code: 'not_allowed',
      });
      const assigned = await update(ada, venue, { assigneeId: grace.userId });
      expect((await move(grace, assigned, { status: 'done', afterId: null })).status).toBe('done');
    });

    it('keeps every column in order through hundreds of moves', async () => {
      const statuses: TaskStatus[] = ['todo', 'in_progress', 'done'];
      const expected = new Map<TaskStatus, string[]>(statuses.map((status) => [status, []]));
      const tasks = new Map<string, Task>();
      for (let index = 0; index < 12; index += 1) {
        const task = await create(ada, { title: `Task ${index}` });
        tasks.set(task.id, task);
        expected.get('todo')!.push(task.id);
      }
      // A seeded generator, so a failure replays the same way.
      let seed = 19;
      const random = (count: number) => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((seed / 2_147_483_648) * count);
      };
      const ids = [...tasks.keys()];

      for (let step = 0; step < 300; step += 1) {
        const task = tasks.get(ids[random(ids.length)]!)!;
        const to = statuses[random(statuses.length)]!;
        const target = expected.get(to)!.filter((id) => id !== task.id);
        const at = random(target.length + 1);
        const afterId = at === 0 ? null : target[at - 1]!;
        const moved = await move(ada, task, { status: to, afterId });
        tasks.set(moved.id, moved);
        for (const status of statuses) {
          expected.set(
            status,
            expected.get(status)!.filter((id) => id !== task.id),
          );
        }
        target.splice(at, 0, task.id);
        expected.set(to, target);
      }

      for (const status of statuses) expect(await column(status)).toEqual(expected.get(status));
    });
  });

  describe('delete', () => {
    it('lets members delete the tasks they made, and owners any', async () => {
      const graces = await create(grace, { title: 'Cut' });
      const assigned = await create(ada, { title: 'Venue', assigneeId: grace.userId });
      const alans = await create(alan, { title: 'Poster' });

      await expect(memory.tasks.delete(grace, project.id, assigned.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await memory.tasks.delete(grace, project.id, graces.id);
      await memory.tasks.delete(ada, project.id, alans.id);
      expect(await board()).toEqual([assigned.id]);
      expect(events('task.deleted')).toEqual([
        {
          type: 'task.deleted',
          actorId: grace.userId,
          payload: { taskId: graces.id, title: 'Cut' },
        },
        {
          type: 'task.deleted',
          actorId: ada.userId,
          payload: { taskId: alans.id, title: 'Poster' },
        },
      ]);
      await expect(memory.tasks.delete(ada, project.id, graces.id)).rejects.toMatchObject({
        code: 'task_not_found',
      });
    });
  });

  describe('my tasks and my lane', () => {
    it('lists my tasks across my projects, soonest due first', async () => {
      const { project: summer } = await memory.projects.create(ada, { title: 'Summer tour' });
      await addMember(memory, summer.id, grace.userId);
      const may = await create(ada, {
        title: 'May',
        assigneeId: grace.userId,
        dueDate: '2026-05-01',
      });
      const april = await create(
        ada,
        { title: 'April', assigneeId: grace.userId, dueDate: '2026-04-01' },
        summer.id,
      );
      const whenever = await create(ada, { title: 'Whenever', assigneeId: grace.userId });
      const done = await create(
        ada,
        { title: 'Done', assigneeId: grace.userId, status: 'done', dueDate: '2026-01-01' },
        summer.id,
      );
      await create(ada, { title: 'Alan’s', assigneeId: alan.userId, dueDate: '2026-01-01' });

      const mine = await memory.tasks.listMine(grace);
      expect(mine.items.map(({ task, projectTitle }) => [task.id, projectTitle])).toEqual([
        [april.id, 'Summer tour'],
        [may.id, 'Spring launch'],
        [whenever.id, 'Spring launch'],
      ]);
      expect(mine.nextCursor).toBeNull();

      const ids = async (input: Parameters<typeof memory.tasks.listMine>[1]) =>
        (await memory.tasks.listMine(grace, input)).items.map(({ task }) => task.id);
      expect(await ids({ status: 'done' })).toEqual([done.id]);
      expect(await ids({ projectId: summer.id })).toEqual([april.id]);
      const first = await memory.tasks.listMine(grace, { limit: 2 });
      expect(await ids({ limit: 2, cursor: first.nextCursor })).toEqual([whenever.id]);
      await expect(memory.tasks.listMine(grace, { projectId: 'summer' })).rejects.toMatchObject({
        code: 'invalid_filter',
      });
      await expect(
        memory.tasks.listMine(grace, { cursor: encodeCursor(['soon', whenever.id]) }),
      ).rejects.toMatchObject({ code: 'invalid_cursor' });
    });

    it('shows my open tasks and my agreed deliverables with their tasks', async () => {
      expect(await memory.tasks.lane(grace, project.id)).toEqual({
        tasks: [],
        moreTasks: false,
        agreement: null,
        deliverables: [],
      });

      const key = await agree();
      const cut = await create(grace, {
        title: 'Cut',
        assigneeId: grace.userId,
        deliverableKey: key,
        dueDate: '2026-03-01',
      });
      const colour = await create(ada, { title: 'Colour', deliverableKey: key, status: 'done' });
      const venue = await create(ada, { title: 'Venue', assigneeId: grace.userId });
      await create(ada, { title: 'Teaser', assigneeId: ada.userId });

      const agreement = (await memory.agreementRepository.current(project.id))!;
      expect(await memory.tasks.lane(grace, project.id)).toEqual({
        tasks: [cut, venue],
        moreTasks: false,
        agreement: { id: agreement.id, version: 1 },
        deliverables: [
          {
            deliverable: agreement.deliverables.find(({ userId }) => userId === grace.userId),
            tasks: [cut, colour],
          },
        ],
      });
      await expect(memory.tasks.lane(linus, project.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });
  });

  describe('when a member leaves', () => {
    it('unassigns their tasks, each as a change', async () => {
      const alans = await create(ada, { title: 'Poster', assigneeId: alan.userId });
      const graces = await create(ada, { title: 'Cut', assigneeId: grace.userId });
      clock.advance({ minutes: 5 });

      await memory.members.leave(alan, project.id);
      expect(await memory.tasks.get(ada, project.id, alans.id)).toEqual({
        ...alans,
        assigneeId: null,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(await memory.tasks.get(ada, project.id, graces.id)).toEqual(graces);
      expect(events('task.updated')).toEqual([
        {
          type: 'task.updated',
          actorId: alan.userId,
          payload: { taskId: alans.id, title: 'Poster', fields: ['assigneeId'], assigneeId: null },
        },
      ]);

      const membership = await memory.membershipRepository.get(project.id, grace.userId);
      await memory.members.remove(ada, project.id, membership!.id);
      expect((await memory.tasks.get(ada, project.id, graces.id)).assigneeId).toBeNull();
    });
  });
});
