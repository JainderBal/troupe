import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentSession } from '../../src/domain/agent-sessions.js';
import type { Project } from '../../src/domain/projects.js';
import type { Task } from '../../src/domain/tasks.js';
import type { AgentSessionRepository } from '../../src/repositories/agent-sessions.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface AgentSessionHarness {
  readonly sessions: AgentSessionRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects, tasks and people they point at. */
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
}

function ids(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

/** The contract every store of agent sessions (#30) passes, each test on an empty one. */
export function agentSessionContract(
  name: string,
  create: () => Promise<AgentSessionHarness>,
): void {
  describe(`AgentSessionRepository contract (${name})`, () => {
    let harness: AgentSessionHarness;
    let ada: string;
    let grace: string;
    let spring: string;
    let trailer: Task;
    const at = new Date('2026-03-01T09:00:00.000Z');
    let sequence = 0;

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    function minutes(n: number): Date {
      return new Date(at.getTime() + n * 60_000);
    }

    async function person(): Promise<string> {
      const id = randomUUID();
      await harness.users.provision({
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
        timezone: 'UTC',
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.projects.insert(created);
      return created.id;
    }

    async function task(inProject = spring): Promise<Task> {
      const created: Task = {
        id: nextId(),
        projectId: inProject,
        number: await harness.tasks.nextNumber(inProject),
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
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.tasks.insert(created);
      return created;
    }

    function session(on: Task, overrides: Partial<AgentSession> = {}): AgentSession {
      return {
        id: nextId(),
        projectId: on.projectId,
        taskId: on.id,
        userId: ada,
        startedAt: at,
        lastSeenAt: at,
        finishedAt: null,
        toolCallCount: 1,
        lastTool: 'start_work',
        ...overrides,
      };
    }

    function findOpen(query: Parameters<AgentSessionRepository['findOpenForUpdate']>[0]) {
      return harness.unitOfWork.run(() => harness.sessions.findOpenForUpdate(query));
    }

    function page(projectId: string, limit = 50, before: AgentSession | null = null) {
      return harness.sessions.list(projectId, {
        before: before === null ? null : { createdAt: before.lastSeenAt, id: before.id },
        limit,
      });
    }

    beforeEach(async () => {
      harness = await create();
      [ada, grace] = [await person(), await person()];
      spring = await project();
      trailer = await task();
    });

    it('keeps one open session per person on a task, and any number finished', async () => {
      const open = session(trailer);
      expect(await harness.sessions.insert(open)).toBe(true);
      expect(await harness.sessions.insert(session(trailer))).toBe(false);
      const done = session(trailer, { finishedAt: at });
      expect(await harness.sessions.insert(done)).toBe(true);
      const theirs = session(trailer, { userId: grace });
      expect(await harness.sessions.insert(theirs)).toBe(true);
      const teaser = session(await task());
      expect(await harness.sessions.insert(teaser)).toBe(true);

      expect(await page(spring)).toEqual(
        [open, done, theirs, teaser].sort((a, b) => (a.id < b.id ? 1 : -1)),
      );
    });

    it("finds a person's open sessions by task, project and last call, in id order", async () => {
      const teaser = await task();
      const summer = await project();
      const poster = await task(summer);
      const onTrailer = session(trailer, { lastSeenAt: minutes(5) });
      const onTeaser = session(teaser, { lastSeenAt: minutes(40) });
      const onPoster = session(poster, { lastSeenAt: minutes(60) });
      const done = session(trailer, { lastSeenAt: minutes(70), finishedAt: minutes(70) });
      const theirs = session(teaser, { userId: grace, lastSeenAt: minutes(70) });
      for (const each of [onPoster, theirs, done, onTeaser, onTrailer]) {
        await harness.sessions.insert(each);
      }

      expect(await findOpen({ userId: ada })).toEqual([onTrailer, onTeaser, onPoster]);
      expect(await findOpen({ userId: ada, taskId: trailer.id })).toEqual([onTrailer]);
      expect(ids(await findOpen({ userId: ada, projectId: spring }))).toEqual(
        ids([onTrailer, onTeaser]),
      );
      expect(ids(await findOpen({ userId: ada, seenAfter: minutes(39) }))).toEqual(
        ids([onTeaser, onPoster]),
      );
      expect(
        ids(await findOpen({ userId: ada, projectId: spring, seenAfter: minutes(40) })),
      ).toEqual([]);
      expect(ids(await findOpen({ userId: grace, taskId: teaser.id }))).toEqual(ids([theirs]));
      expect(await findOpen({ userId: grace, taskId: trailer.id })).toEqual([]);
    });

    it('saves calls, the last one and the end, after which a new session can open', async () => {
      const open = session(trailer);
      await harness.sessions.insert(open);
      const later: AgentSession = {
        ...open,
        lastSeenAt: minutes(9),
        toolCallCount: 4,
        lastTool: 'post_update',
      };
      await harness.unitOfWork.run(() => harness.sessions.update(later));
      expect(await findOpen({ userId: ada, taskId: trailer.id })).toEqual([later]);

      const done: AgentSession = { ...later, finishedAt: later.lastSeenAt };
      await harness.unitOfWork.run(() => harness.sessions.update(done));
      expect(await findOpen({ userId: ada, taskId: trailer.id })).toEqual([]);
      expect(await page(spring)).toEqual([done]);
      const again = session(trailer, { startedAt: minutes(10), lastSeenAt: minutes(10) });
      expect(await harness.sessions.insert(again)).toBe(true);
    });

    it("lists a project's sessions last seen first, then by id, a page at a time", async () => {
      const teaser = await task();
      const first = session(trailer, { lastSeenAt: minutes(5) });
      const tieLow = session(teaser, { lastSeenAt: minutes(20) });
      const tieHigh = session(trailer, { userId: grace, lastSeenAt: minutes(20) });
      const newest = session(teaser, { userId: grace, lastSeenAt: minutes(30) });
      const elsewhere = session(await task(await project()), { lastSeenAt: minutes(90) });
      for (const each of [first, tieLow, tieHigh, newest, elsewhere]) {
        await harness.sessions.insert(each);
      }

      const one = await page(spring, 2);
      expect(ids(one)).toEqual(ids([newest, tieHigh, tieLow]));
      const two = await page(spring, 2, tieHigh);
      expect(ids(two)).toEqual(ids([tieLow, first]));
      expect(await page(spring, 2, first)).toEqual([]);
    });

    it('go with their task, and with their project', async () => {
      const teaser = await task();
      await harness.sessions.insert(session(trailer));
      await harness.sessions.insert(session(trailer, { finishedAt: at }));
      const kept = session(teaser);
      await harness.sessions.insert(kept);

      await harness.unitOfWork.run(() => harness.tasks.delete(spring, trailer.id));
      expect(await page(spring)).toEqual([kept]);
      expect(await findOpen({ userId: ada })).toEqual([kept]);

      await harness.unitOfWork.run(() => harness.projects.delete(spring));
      expect(await page(spring)).toEqual([]);
      expect(await findOpen({ userId: ada })).toEqual([]);
    });
  });
}
