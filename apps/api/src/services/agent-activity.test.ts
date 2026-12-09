import { beforeEach, describe, expect, it } from 'vitest';
import { AGENT_IDLE_AFTER_MS } from '../domain/agent-sessions.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { AgentSessionRepository } from '../repositories/agent-sessions.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { AgentActivityService, type SessionEffect } from './agent-activity.js';

describe('AgentActivityService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns both projects. */
  let ada: Actor;
  /** In the spring project. */
  let grace: Actor;
  /** In neither. */
  let linus: Actor;
  let spring: Project;
  let summer: Project;
  let trailer: Task;
  let teaser: Task;
  let poster: Task;
  const start = new Date('2026-02-01T10:00:00.000Z');

  beforeEach(async () => {
    clock = new FixedClock(start.toISOString());
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    trailer = await memory.tasks.create(ada, spring.id, { title: 'Cut the trailer' });
    teaser = await memory.tasks.create(ada, spring.id, { title: 'Cut the teaser' });
    poster = await memory.tasks.create(ada, summer.id, { title: 'Print the poster' });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function minutesIn(minutes: number): Date {
    return new Date(start.getTime() + minutes * 60_000);
  }

  /** A call by someone's Claude Code, now: about a task when `task` is given. */
  function call(
    actor: Actor,
    tool: string,
    where: { project?: Project | null; task?: Task; effect?: SessionEffect } = {},
  ): Promise<void> {
    const projectId = where.task?.projectId ?? where.project?.id ?? null;
    return memory.agentActivity.seen({
      userId: actor.userId,
      tool,
      at: clock.now(),
      projectId,
      taskId: where.task?.id ?? null,
      effect: where.effect ?? null,
    });
  }

  /** What members see of a project's sessions, last seen first. */
  async function activity(project: Project = spring, viewer: Actor = ada) {
    const page = await memory.agentActivity.list(viewer, project.id);
    return page.items.map(({ session, status, person, task }) => ({
      who: person?.displayName,
      task: task.title,
      status,
      calls: session.toolCallCount,
      lastTool: session.lastTool,
    }));
  }

  it('opens a session with start_work, counts every call, and finishes it with finish_work', async () => {
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    clock.advance({ minutes: 2 });
    await call(grace, 'get_task_brief', { task: trailer });
    clock.advance({ minutes: 3 });
    await call(grace, 'read_chat', { project: spring });
    clock.advance({ minutes: 1 });
    await call(grace, 'whoami');
    clock.advance({ minutes: 4 });
    await call(grace, 'finish_work', { task: trailer, effect: 'finish' });

    const page = await memory.agentActivity.list(ada, spring.id);
    expect(page).toEqual({
      items: [
        {
          session: {
            id: expect.any(String) as string,
            projectId: spring.id,
            taskId: trailer.id,
            userId: grace.userId,
            startedAt: start,
            lastSeenAt: minutesIn(10),
            finishedAt: minutesIn(10),
            toolCallCount: 5,
            lastTool: 'finish_work',
          },
          status: 'finished',
          person: expect.objectContaining({ id: grace.userId, displayName: 'grace' }) as unknown,
          task: trailer,
        },
      ],
      nextCursor: null,
    });
  });

  it('goes idle after 30 minutes without a call, and works again with a call about its task', async () => {
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    clock.advance({ ms: AGENT_IDLE_AFTER_MS - 1 });
    expect(await activity()).toMatchObject([{ status: 'working', calls: 1 }]);
    clock.advance({ ms: 1 });
    expect(await activity()).toMatchObject([{ status: 'idle', calls: 1 }]);

    // Catching up on the project is not work on the task.
    await call(grace, 'read_chat', { project: spring });
    expect(await activity()).toMatchObject([{ status: 'idle', calls: 1 }]);
    await call(grace, 'post_update', { task: trailer });
    expect(await activity()).toMatchObject([
      { status: 'working', calls: 2, lastTool: 'post_update' },
    ]);
    clock.advance({ minutes: 5 });
    await call(grace, 'finish_work', { task: trailer, effect: 'finish' });
    clock.advance({ hours: 2 });
    expect(await activity()).toMatchObject([{ status: 'finished', calls: 3 }]);
  });

  it('opens nothing for reading a task, and keeps a finish with no start as a session', async () => {
    await call(grace, 'get_task_brief', { task: trailer });
    await call(grace, 'read_notes', { task: trailer });
    expect(await activity()).toEqual([]);

    await call(grace, 'finish_work', { task: trailer, effect: 'finish' });
    clock.advance({ minutes: 1 });
    // A new start opens a new session: the last one finished.
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    expect(await activity()).toEqual([
      {
        who: 'grace',
        task: 'Cut the trailer',
        status: 'working',
        calls: 1,
        lastTool: 'start_work',
      },
      {
        who: 'grace',
        task: 'Cut the trailer',
        status: 'finished',
        calls: 1,
        lastTool: 'finish_work',
      },
    ]);
  });

  it('keeps one session per person on a task, and counts other calls towards working ones', async () => {
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    await call(grace, 'start_work', { task: teaser, effect: 'start' });
    await call(ada, 'start_work', { task: trailer, effect: 'start' });
    await call(ada, 'start_work', { task: poster, effect: 'start' });
    clock.advance({ minutes: 1 });
    // Starting again counts towards the session already open.
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    clock.advance({ minutes: 1 });
    // A call in a project counts towards the caller's working sessions there...
    await call(grace, 'read_chat', { project: spring });
    clock.advance({ minutes: 1 });
    // ...and one about no project towards all of them.
    await call(ada, 'list_projects');

    expect(await activity()).toEqual([
      {
        who: 'ada',
        task: 'Cut the trailer',
        status: 'working',
        calls: 2,
        lastTool: 'list_projects',
      },
      { who: 'grace', task: 'Cut the teaser', status: 'working', calls: 2, lastTool: 'read_chat' },
      { who: 'grace', task: 'Cut the trailer', status: 'working', calls: 3, lastTool: 'read_chat' },
    ]);
    expect(await activity(summer)).toEqual([
      {
        who: 'ada',
        task: 'Print the poster',
        status: 'working',
        calls: 2,
        lastTool: 'list_projects',
      },
    ]);
  });

  it('counts a call towards a session another call opened while it looked', async () => {
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    const sessions = memory.agentSessionRepository;
    let looked = false;
    // The first look misses the session, as one from a call that ran alongside would.
    const racing: AgentSessionRepository = {
      insert: (session) => sessions.insert(session),
      findOpenForUpdate: (query) => {
        if (looked) return sessions.findOpenForUpdate(query);
        looked = true;
        return Promise.resolve([]);
      },
      update: (session) => sessions.update(session),
      list: (projectId, query) => sessions.list(projectId, query),
    };
    const activityWithRace = new AgentActivityService({
      unitOfWork: identity.unitOfWork,
      authz: memory.authz,
      sessions: racing,
      tasks: memory.taskRepository,
      users: identity.users,
      ids: memory.ids,
      clock,
    });
    clock.advance({ minutes: 1 });
    await activityWithRace.seen({
      userId: grace.userId,
      tool: 'start_work',
      at: clock.now(),
      projectId: spring.id,
      taskId: trailer.id,
      effect: 'start',
    });

    expect(await activity()).toMatchObject([{ who: 'grace', status: 'working', calls: 2 }]);
  });

  it("lists a project's sessions to its members, last seen first, a page at a time", async () => {
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    clock.advance({ minutes: 1 });
    await call(ada, 'start_work', { task: teaser, effect: 'start' });

    const first = await memory.agentActivity.list({ ...grace, via: 'claude_code' }, spring.id, {
      limit: 1,
    });
    expect(first.items.map(({ task }) => task.id)).toEqual([teaser.id]);
    const next = await memory.agentActivity.list(grace, spring.id, {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(next.items.map(({ task }) => task.id)).toEqual([trailer.id]);
    expect(next.nextCursor).toBeNull();

    for (const outsider of [
      linus,
      { ...grace, via: 'claude_code' as const, projectId: summer.id },
    ]) {
      await expect(memory.agentActivity.list(outsider, spring.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    }
    await expect(
      memory.agentActivity.list(ada, spring.id, { cursor: 'not-a-cursor' }),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
  });

  it('lets sessions go with their task', async () => {
    await call(grace, 'start_work', { task: trailer, effect: 'start' });
    await call(grace, 'start_work', { task: teaser, effect: 'start' });
    await memory.tasks.delete(ada, spring.id, trailer.id);

    expect(await activity()).toMatchObject([{ task: 'Cut the teaser' }]);
  });
});
