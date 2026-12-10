import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../../src/domain/projects.js';
import { OPEN_STATUSES, type Task, UNASSIGNED } from '../../src/domain/tasks.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import {
  type AssignedQuery,
  type BoardQuery,
  NO_DUE_DATE,
  type TaskRepository,
} from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

/** Task numbers (#28), unique in each project as Postgres requires. */
let taskNumbers = 0;

export interface TaskHarness {
  readonly tasks: TaskRepository;
  /** For the projects, memberships and people that tasks point at. */
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
}

function ids(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

/** The contract every task store passes. `create` returns an empty store for each test. */
export function taskContract(name: string, create: () => Promise<TaskHarness>): void {
  describe(`TaskRepository contract (${name})`, () => {
    let tasks: TaskRepository;
    let projects: ProjectRepository;
    let memberships: MembershipRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const later = new Date('2026-03-01T10:00:00.000Z');
    let sequence = 0;

    beforeEach(async () => {
      ({ tasks, projects, memberships, users } = await create());
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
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

    async function project(createdBy: string, overrides: Partial<Project> = {}): Promise<string> {
      const created: Project = {
        id: nextId(),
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
        ...overrides,
      };
      await projects.insert(created);
      return created.id;
    }

    async function join(projectId: string, userId: string, leftAt: Date | null = null) {
      const id = nextId();
      await memberships.insert({
        id,
        projectId,
        userId,
        role: 'member',
        roleId: null,
        refCode: `R${id.slice(-8)}`,
        showOnPage: false,
        joinedAt: at,
        leftAt,
      });
    }

    function task(projectId: string, createdBy: string, overrides: Partial<Task> = {}): Task {
      return {
        id: nextId(),
        projectId,
        number: (taskNumbers += 1),
        title: 'Cut the trailer',
        description: null,
        kind: 'work',
        assigneeId: null,
        dueDate: null,
        status: 'todo',
        blockedReason: null,
        doneAt: overrides.status === 'done' ? at : null,
        priority: 'normal',
        labels: [],
        rank: 'i',
        deliverableKey: null,
        requiresReview: false,
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
        ...overrides,
      };
    }

    async function insert(...rows: Task[]): Promise<void> {
      for (const row of rows) await tasks.insert(row);
    }

    function board(overrides: Partial<BoardQuery> = {}): BoardQuery {
      return {
        status: null,
        assignee: null,
        kind: null,
        label: null,
        dueBefore: null,
        after: null,
        limit: 50,
        ...overrides,
      };
    }

    function assigned(overrides: Partial<AssignedQuery> = {}): AssignedQuery {
      return { projectId: null, statuses: OPEN_STATUSES, after: null, limit: 50, ...overrides };
    }

    it('stores a task and finds it only in its own project', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const saved = task(projectId, ada, {
        description: 'First pass, then colour.',
        kind: 'ops',
        assigneeId: ada,
        dueDate: '2026-04-01',
        priority: 'high',
        labels: ['edit', 'b-roll'],
        deliverableKey: 'film',
        requiresReview: true,
      });
      await tasks.insert(saved);

      expect(await tasks.get(projectId, saved.id)).toEqual(saved);
      expect(await tasks.get(await project(ada), saved.id)).toBeNull();
      expect(await tasks.get(projectId, randomUUID())).toBeNull();
    });

    it('finds several of a project’s tasks by id at once', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const first = task(projectId, ada);
      const second = task(projectId, ada, { title: 'Cut the teaser' });
      const elsewhere = task(await project(ada), ada);
      await insert(first, second, elsewhere);

      const found = await tasks.getMany(projectId, [second.id, first.id, second.id, elsewhere.id]);
      expect(found.sort((a, b) => a.number - b.number)).toEqual([first, second]);
      expect(await tasks.getMany(projectId, [randomUUID()])).toEqual([]);
      expect(await tasks.getMany(projectId, [])).toEqual([]);
    });

    it('changes and deletes a task, and refuses ones it does not have', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const other = await project(ada);
      const saved = task(projectId, ada);
      await tasks.insert(saved);

      const changed: Task = {
        ...saved,
        title: 'Cut the teaser',
        status: 'blocked',
        blockedReason: 'Waiting on footage',
        rank: 'r',
        labels: ['colour'],
        updatedAt: later,
        version: 2,
      };
      await tasks.update(changed);
      expect(await tasks.get(projectId, saved.id)).toEqual(changed);

      const notFound = { code: 'task_not_found' };
      await expect(tasks.update({ ...changed, projectId: other })).rejects.toMatchObject(notFound);
      await expect(tasks.update(task(projectId, ada))).rejects.toMatchObject(notFound);
      await expect(tasks.delete(other, saved.id)).rejects.toMatchObject(notFound);
      await tasks.delete(projectId, saved.id);
      expect(await tasks.get(projectId, saved.id)).toBeNull();
      await expect(tasks.delete(projectId, saved.id)).rejects.toMatchObject(notFound);
    });

    it('lists the board in rank order, then by id, a page at a time', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const last = task(projectId, ada, { rank: 'r' });
      const tiedFirst = task(projectId, ada, { rank: 'i' });
      const first = task(projectId, ada, { rank: '9' });
      // Ranks are per column, so another column may hold the same one.
      const tiedSecond = task(projectId, ada, { rank: 'i', status: 'done' });
      await insert(last, tiedFirst, first, tiedSecond);
      await tasks.insert(task(await project(ada), ada, { rank: '1' }));

      expect(ids(await tasks.list(projectId, board()))).toEqual(
        ids([first, tiedFirst, tiedSecond, last]),
      );
      // A page holds one more task than asked for, to show there are more.
      expect(ids(await tasks.list(projectId, board({ limit: 1 })))).toEqual(
        ids([first, tiedFirst]),
      );
      expect(
        ids(await tasks.list(projectId, board({ after: { rank: 'i', id: tiedFirst.id } }))),
      ).toEqual(ids([tiedSecond, last]));
    });

    it('filters the board by column, assignee, kind, label and due date', async () => {
      const ada = await user();
      const grace = await user();
      const projectId = await project(ada);
      const mine = task(projectId, ada, {
        rank: '1',
        assigneeId: ada,
        labels: ['edit'],
        dueDate: '2026-04-01',
      });
      const errand = task(projectId, ada, {
        rank: '2',
        status: 'in_progress',
        kind: 'ops',
        assigneeId: grace,
        dueDate: '2026-05-01',
      });
      const open = task(projectId, ada, { rank: '3', labels: ['edit', 'colour'] });
      await insert(mine, errand, open);
      await tasks.insert(task(await project(ada), ada, { assigneeId: ada, labels: ['edit'] }));

      const listed = async (query: Partial<BoardQuery>) =>
        ids(await tasks.list(projectId, board(query)));
      expect(await listed({ status: 'in_progress' })).toEqual([errand.id]);
      expect(await listed({ status: 'blocked' })).toEqual([]);
      expect(await listed({ assignee: ada })).toEqual([mine.id]);
      expect(await listed({ assignee: UNASSIGNED })).toEqual([open.id]);
      expect(await listed({ kind: 'ops' })).toEqual([errand.id]);
      expect(await listed({ label: 'edit' })).toEqual([mine.id, open.id]);
      expect(await listed({ label: 'sound' })).toEqual([]);
      // Due strictly before the date; an undated task never is.
      expect(await listed({ dueBefore: '2026-05-01' })).toEqual([mine.id]);
      expect(await listed({ dueBefore: '2026-05-02' })).toEqual([mine.id, errand.id]);
      expect(await listed({ label: 'edit', assignee: UNASSIGNED })).toEqual([open.id]);
    });

    it('finds the ranks around a place in a column', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const nobody = randomUUID();
      expect(await tasks.lastRank(projectId, 'todo')).toBeNull();
      expect(await tasks.nextRank(projectId, 'todo', null, nobody)).toBeNull();

      const low = task(projectId, ada, { rank: '5' });
      const middle = task(projectId, ada, { rank: 'i' });
      const high = task(projectId, ada, { rank: 'r' });
      await insert(high, low, middle, task(projectId, ada, { rank: 'z', status: 'done' }));
      await tasks.insert(task(await project(ada), ada, { rank: 'z' }));

      expect(await tasks.lastRank(projectId, 'todo')).toBe('r');
      expect(await tasks.lastRank(projectId, 'done')).toBe('z');
      expect(await tasks.lastRank(projectId, 'blocked')).toBeNull();
      expect(await tasks.nextRank(projectId, 'todo', null, nobody)).toBe('5');
      expect(await tasks.nextRank(projectId, 'todo', '5', nobody)).toBe('i');
      expect(await tasks.nextRank(projectId, 'todo', '6', nobody)).toBe('i');
      expect(await tasks.nextRank(projectId, 'todo', 'r', nobody)).toBeNull();
      // The task being moved is not its own neighbour.
      expect(await tasks.nextRank(projectId, 'todo', '5', middle.id)).toBe('r');
      expect(await tasks.nextRank(projectId, 'todo', null, low.id)).toBe('i');
    });

    it('lists a person’s tasks in their current projects, soonest due first', async () => {
      const ada = await user();
      const grace = await user();
      const spring = await project(ada, { title: 'Spring launch' });
      const summer = await project(ada, { title: 'Summer tour' });
      const left = await project(ada);
      const finished = await project(ada, { status: 'done', completedAt: at });
      const stranger = await project(ada);
      await join(spring, grace);
      await join(summer, grace);
      await join(left, grace, at);
      await join(finished, grace);

      const hers = (projectId: string, overrides: Partial<Task>) =>
        task(projectId, ada, { assigneeId: grace, ...overrides });
      const may = hers(spring, { dueDate: '2026-05-01' });
      const april = hers(summer, { dueDate: '2026-04-01', status: 'in_progress' });
      const undated = hers(spring, { status: 'blocked', blockedReason: 'Venue' });
      const undatedLater = hers(summer, {});
      const done = hers(summer, { dueDate: '2026-04-01', status: 'done' });
      await insert(may, april, undated, undatedLater, done);
      await insert(
        // Not hers to do: a project she left, one that is over, one she never joined, Ada's task.
        hers(left, { dueDate: '2026-01-01' }),
        hers(finished, { dueDate: '2026-01-01' }),
        hers(stranger, { dueDate: '2026-01-01' }),
        task(spring, ada, { assigneeId: ada, dueDate: '2026-01-01' }),
      );

      const listed = await tasks.listAssigned(grace, assigned());
      expect(ids(listed.map(({ task }) => task))).toEqual(ids([april, may, undated, undatedLater]));
      expect(listed.map(({ projectTitle }) => projectTitle)).toEqual([
        'Summer tour',
        'Spring launch',
        'Spring launch',
        'Summer tour',
      ]);
      expect(listed[0]!.task).toEqual(april);

      const page = async (query: Partial<AssignedQuery>) =>
        ids((await tasks.listAssigned(grace, assigned(query))).map(({ task }) => task));
      expect(await page({ projectId: spring })).toEqual(ids([may, undated]));
      expect(await page({ statuses: ['done'] })).toEqual([done.id]);
      expect(await page({ statuses: [] })).toEqual([]);
      expect(await page({ limit: 2 })).toEqual(ids([april, may, undated]));
      expect(await page({ after: { dueDate: '2026-05-01', id: may.id } })).toEqual(
        ids([undated, undatedLater]),
      );
      expect(await page({ after: { dueDate: NO_DUE_DATE, id: undated.id } })).toEqual([
        undatedLater.id,
      ]);
    });

    it('lists every task assigned to a person, wherever it is, for their export (#58)', async () => {
      const ada = await user();
      const grace = await user();
      const spring = await project(ada, { title: 'Spring launch' });
      const finished = await project(ada, { status: 'done', completedAt: at });
      await join(spring, grace);
      await join(finished, grace);

      const hers = (projectId: string, overrides: Partial<Task> = {}) =>
        task(projectId, ada, { assigneeId: grace, ...overrides });
      const mine = [
        hers(spring, { status: 'done', doneAt: at }),
        hers(spring, { status: 'blocked', blockedReason: 'Venue' }),
        hers(finished),
      ];
      await insert(...mine, task(spring, ada, { assigneeId: ada }), task(finished, ada));

      const byPlace = (a: Task, b: Task) =>
        a.projectId.localeCompare(b.projectId) || a.number - b.number;
      expect(await tasks.assignedTo(grace)).toEqual([...mine].sort(byPlace));
      expect(await tasks.assignedTo(await user())).toEqual([]);
    });

    it('lists the tasks linked to deliverables, in board order', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const filmLate = task(projectId, ada, { rank: 'r', deliverableKey: 'film' });
      const filmEarly = task(projectId, ada, { rank: 'i', deliverableKey: 'film' });
      const posts = task(projectId, ada, { rank: '5', status: 'done', deliverableKey: 'posts' });
      await insert(filmLate, filmEarly, posts, task(projectId, ada, { rank: '1' }));
      await tasks.insert(task(await project(ada), ada, { deliverableKey: 'film' }));

      expect(ids(await tasks.listLinked(projectId, ['film', 'posts']))).toEqual(
        ids([posts, filmEarly, filmLate]),
      );
      expect(ids(await tasks.listLinked(projectId, ['film']))).toEqual(ids([filmEarly, filmLate]));
      expect(await tasks.listLinked(projectId, [])).toEqual([]);
    });

    it('unassigns a person’s tasks in one project, each as a new version', async () => {
      const ada = await user();
      const grace = await user();
      const spring = await project(ada);
      const summer = await project(ada);
      const second = task(spring, ada, { rank: 'r', assigneeId: grace });
      const first = task(spring, ada, { rank: 'i', assigneeId: grace, status: 'done' });
      const elsewhere = task(summer, ada, { assigneeId: grace });
      const adas = task(spring, ada, { assigneeId: ada });
      await insert(second, first, elsewhere, adas);

      const unassigned = await tasks.unassign(spring, grace, later);
      const after = (row: Task): Task => ({
        ...row,
        assigneeId: null,
        updatedAt: later,
        version: 2,
      });
      expect(unassigned).toEqual([after(first), after(second)]);
      expect(await tasks.get(spring, second.id)).toEqual(after(second));
      expect(await tasks.get(summer, elsewhere.id)).toEqual(elsewhere);
      expect(await tasks.get(spring, adas.id)).toEqual(adas);
      expect(await tasks.unassign(spring, grace, later)).toEqual([]);
    });

    it('gives each project its task numbers in turn, and never one twice', async () => {
      const ada = await user();
      const spring = await project(ada);
      const summer = await project(ada);
      expect([await tasks.nextNumber(spring), await tasks.nextNumber(spring)]).toEqual([1, 2]);
      expect(await tasks.nextNumber(summer)).toBe(1);

      const third = task(spring, ada, { number: await tasks.nextNumber(spring) });
      await tasks.insert(third);
      await tasks.delete(spring, third.id);
      expect(await tasks.nextNumber(spring)).toBe(4);
    });

    it('finds a task by its number, in a project or across a person’s current projects', async () => {
      const [ada, grace] = [await user(), await user()];
      const [spring, summer, winter, other] = [
        await project(ada),
        await project(ada),
        await project(ada),
        await project(ada),
      ];
      await join(spring, grace);
      await join(summer, grace);
      await join(winter, grace, later);
      const inSpring = task(spring, ada, { number: 7 });
      const inSummer = task(summer, ada, { number: 7 });
      const inWinter = task(winter, ada, { number: 7 });
      const inOther = task(other, ada, { number: 7 });
      const eighth = task(spring, ada, { number: 8 });
      await insert(inSummer, inSpring, inWinter, inOther, eighth);

      expect(await tasks.getByNumber(spring, 7)).toEqual(inSpring);
      expect(await tasks.getByNumber(spring, 9)).toBeNull();
      // Ended memberships and projects the person is not in count for nothing.
      expect(ids(await tasks.listByNumber(grace, 7))).toEqual([inSpring.id, inSummer.id]);
      expect(ids(await tasks.listByNumber(grace, 8))).toEqual([eighth.id]);
      expect(await tasks.listByNumber(grace, 9)).toEqual([]);
    });

    it('finds open tasks by title regardless of case, counts columns and lists what is due', async () => {
      const ada = await user();
      const spring = await project(ada);
      const other = await project(ada);
      const trailer = task(spring, ada, { title: 'Cut the Trailer', rank: 'b' });
      const again = task(spring, ada, {
        title: 'cut the trailer',
        status: 'blocked',
        blockedReason: 'Waiting for music',
        rank: 'a',
      });
      const done = task(spring, ada, { title: 'Cut the trailer', status: 'done' });
      const teaser = task(spring, ada, { title: 'Post the teaser', dueDate: '2026-03-09' });
      const venue = task(spring, ada, { title: 'Book a venue', dueDate: '2026-03-02' });
      const tie = task(spring, ada, { title: 'Book a bus', dueDate: '2026-03-02' });
      const finished = task(spring, ada, { title: 'Old', dueDate: '2026-03-01', status: 'done' });
      const elsewhere = task(other, ada, { title: 'Cut the trailer', dueDate: '2026-03-01' });
      await insert(trailer, again, done, teaser, venue, tie, finished, elsewhere);

      expect(ids(await tasks.findOpenByTitles(spring, ['CUT THE TRAILER', 'Nothing']))).toEqual([
        again.id,
        trailer.id,
      ]);
      expect(await tasks.findOpenByTitles(spring, [])).toEqual([]);
      expect(await tasks.countByStatus(spring)).toEqual({
        todo: 4,
        in_progress: 0,
        blocked: 1,
        in_review: 0,
        done: 2,
      });
      expect(await tasks.countByStatus(await project(ada))).toEqual({
        todo: 0,
        in_progress: 0,
        blocked: 0,
        in_review: 0,
        done: 0,
      });
      const [first, second] = [venue, tie].sort((a, b) => a.number - b.number);
      expect(ids(await tasks.listDue(spring, 10))).toEqual([first!.id, second!.id, teaser.id]);
      expect(ids(await tasks.listDue(spring, 1))).toEqual([first!.id]);
    });

    it('lists the open tasks and those done after a time, by number, for a brief', async () => {
      const ada = await user();
      const spring = await project(ada);
      const other = await project(ada);
      const later = new Date(at.getTime() + 60_000);
      const open = task(spring, ada, { title: 'Book the bus' });
      const blocked = task(spring, ada, { status: 'blocked', blockedReason: 'Venue' });
      const doneBefore = task(spring, ada, { status: 'done' });
      const doneAfter = task(spring, ada, { status: 'done', doneAt: later });
      const elsewhere = task(other, ada, { status: 'done', doneAt: later });
      await insert(doneAfter, open, doneBefore, blocked, elsewhere);

      // Done at `at` exactly is not after it.
      expect(ids(await tasks.listOpenAndDoneAfter(spring, at))).toEqual(
        [open, blocked, doneAfter].sort((a, b) => a.number - b.number).map(({ id }) => id),
      );
      expect(await tasks.listOpenAndDoneAfter(spring, later)).toEqual([
        await tasks.get(spring, open.id),
        await tasks.get(spring, blocked.id),
      ]);
    });

    it('deletes a project’s tasks with the project', async () => {
      const ada = await user();
      const projectId = await project(ada, { status: 'forming', activatedAt: null });
      const saved = task(projectId, ada);
      await tasks.insert(saved);
      await tasks.nextNumber(projectId);

      await projects.delete(projectId);
      expect(await tasks.get(projectId, saved.id)).toBeNull();
    });
  });
}
