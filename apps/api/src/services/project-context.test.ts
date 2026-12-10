import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { CONTEXT_DUE_TASKS } from './project-context.js';

describe('ProjectContextService', () => {
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let alan: Actor;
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
      plan: 'A short film for the spring drop.',
    }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    await addMember(memory, spring.id, alan.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function agent(actor: Actor, projectId?: string): Actor {
    return projectId === undefined
      ? { ...actor, via: 'claude_code' }
      : { ...actor, via: 'claude_code', projectId };
  }

  it('shows a forming project with nothing agreed or on the board yet', async () => {
    const context = await memory.projectContext.context(agent(grace), spring.id);
    expect(context).toEqual({
      project: spring,
      role: 'member',
      members: expect.any(Array) as unknown,
      agreement: null,
      board: { todo: 0, in_progress: 0, blocked: 0, in_review: 0, done: 0 },
      due: [],
    });
    expect(context.members.map(({ user, membership }) => [user.id, membership.role])).toEqual([
      [ada.userId, 'owner'],
      [grace.userId, 'member'],
      [alan.userId, 'member'],
    ]);
  });

  it('shows the agreement, the board by column and the open tasks due soonest', async () => {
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
    const create = (title: string, more: Record<string, unknown> = {}) =>
      memory.tasks.create(grace, spring.id, { title, ...more });
    const later = await create('Print the posters', { dueDate: '2026-03-05' });
    const sooner = await create('Cut the trailer', {
      dueDate: '2026-03-01',
      status: 'in_progress',
    });
    await create('Find a venue');
    await create('Book the bus', { dueDate: '2026-02-20', status: 'done' });
    const soonest = await create('Clear the music', {
      dueDate: '2026-02-25',
      status: 'blocked',
      blockedReason: 'Waiting on the label',
    });

    const context = await memory.projectContext.context(ada, spring.id);
    expect(context.role).toBe('owner');
    expect(context.agreement).toEqual(await memory.agreementRepository.current(spring.id));
    expect(context.board).toEqual({ todo: 2, in_progress: 1, blocked: 1, in_review: 0, done: 1 });
    // Undated and done tasks are not due.
    expect(context.due.map(({ id }) => id)).toEqual([soonest.id, sooner.id, later.id]);
  });

  it('shows someone still joining what they read: no plan, board or tasks (#94)', async () => {
    await memory.tasks.create(ada, spring.id, { title: 'Cut the trailer', dueDate: '2026-03-01' });
    await addMember(memory, spring.id, linus.userId, 'joining');

    const context = await memory.projectContext.context(agent(linus), spring.id);
    expect(context).toEqual({
      project: { ...spring, plan: null },
      role: 'joining',
      members: expect.any(Array) as unknown,
      agreement: null,
      board: null,
      due: [],
    });
    expect(context.members.map(({ user, membership }) => [user.id, membership.role])).toEqual([
      [ada.userId, 'owner'],
      [grace.userId, 'member'],
      [alan.userId, 'member'],
      [linus.userId, 'joining'],
    ]);
  });

  it(`lists at most ${String(CONTEXT_DUE_TASKS)} due tasks`, async () => {
    for (let day = 1; day <= CONTEXT_DUE_TASKS + 1; day += 1) {
      await memory.tasks.create(ada, spring.id, {
        title: `Post ${String(day)}`,
        dueDate: `2026-03-${String(day).padStart(2, '0')}`,
      });
    }
    const { due } = await memory.projectContext.context(alan, spring.id);
    expect(due.map(({ title }) => title)).toEqual(
      Array.from({ length: CONTEXT_DUE_TASKS }, (_, n) => `Post ${String(n + 1)}`),
    );
  });

  it("is for the project's members, within a limited token's project", async () => {
    for (const actor of [linus, agent(grace, summer.id)]) {
      await expect(memory.projectContext.context(actor, spring.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    }
    expect((await memory.projectContext.context(agent(grace, spring.id), spring.id)).role).toBe(
      'member',
    );
  });
});
