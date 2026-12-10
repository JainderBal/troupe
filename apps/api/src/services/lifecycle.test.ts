import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, Forbidden, InvalidState, NotFound } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('LifecycleService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  /** Not in the project. */
  let linus: Actor;
  let project: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** Grace proposes a 60/40 split and Ada accepts it: agreement version 1. */
  async function agree() {
    await memory.terms.propose(grace, project.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 6_000 },
        { userId: grace.userId, bps: 4_000 },
      ],
    });
    await memory.terms.accept(ada, project.id, 1);
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, payload }) => ({ type, payload }));
  }

  async function stored(): Promise<Project> {
    return (await memory.projectRepository.get(project.id))!;
  }

  describe('activate', () => {
    it('starts a forming project with an agreement and two members', async () => {
      await agree();
      clock.advance({ hours: 1 });

      const view = await memory.lifecycle.activate(ada, project.id);

      expect(view).toEqual({
        project: {
          ...project,
          status: 'active',
          activatedAt: clock.now(),
          updatedAt: clock.now(),
          version: 2,
        },
        role: 'owner',
      });
      expect(await stored()).toEqual(view.project);
      expect(events('project.activated')).toEqual([
        { type: 'project.activated', payload: { agreementVersion: 1 } },
      ]);
    });

    it('needs an agreement first', async () => {
      const error = await memory.lifecycle.activate(ada, project.id).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InvalidState);
      expect(error).toMatchObject({ code: 'agreement_missing' });
      expect((await stored()).status).toBe('forming');
    });

    it('needs two members, even with an agreement', async () => {
      const { project: solo } = await memory.projects.create(ada, { title: 'Solo' });
      // A project of one agrees as soon as its member proposes.
      await memory.terms.propose(ada, solo.id, {
        deliverables: [],
        split: [{ userId: ada.userId, bps: 10_000 }],
      });

      const error = await memory.lifecycle.activate(ada, solo.id).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Conflict);
      expect(error).toMatchObject({
        code: 'too_few_members',
        details: { members: 1, minimum: 2 },
      });
    });

    it('counts the members there are now: one who left after agreeing does not count', async () => {
      await agree();
      await memory.members.leave(grace, project.id);

      await expect(memory.lifecycle.activate(ada, project.id)).rejects.toMatchObject({
        code: 'too_few_members',
      });
    });

    it('does not count someone still joining (#94)', async () => {
      const { project: solo } = await memory.projects.create(ada, { title: 'Solo' });
      await memory.terms.propose(ada, solo.id, {
        deliverables: [],
        split: [{ userId: ada.userId, bps: 10_000 }],
      });
      await addMember(memory, solo.id, linus.userId, 'joining');

      await expect(memory.lifecycle.activate(ada, solo.id)).rejects.toMatchObject({
        code: 'too_few_members',
        details: { members: 1, minimum: 2 },
      });
    });

    it('is for owners, in the web app, once', async () => {
      await agree();
      await expect(memory.lifecycle.activate(grace, project.id)).rejects.toThrow(Forbidden);
      await expect(
        memory.lifecycle.activate({ ...ada, via: 'claude_code' }, project.id),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      await expect(memory.lifecycle.activate(linus, project.id)).rejects.toThrow(NotFound);

      await memory.lifecycle.activate(ada, project.id);
      await expect(memory.lifecycle.activate(ada, project.id)).rejects.toMatchObject({
        code: 'project_active',
      });
      expect(events('project.activated')).toHaveLength(1);
    });
  });

  describe('complete', () => {
    it('finishes an active project and cancels its open proposal', async () => {
      await agree();
      await memory.lifecycle.activate(ada, project.id);
      // An amendment under way when the work ends can no longer be agreed.
      await memory.terms.propose(grace, project.id, {
        basedOnVersion: 1,
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
        ],
      });
      clock.advance({ days: 30 });

      const view = await memory.lifecycle.complete(ada, project.id);

      expect(view.project).toMatchObject({
        status: 'done',
        completedAt: clock.now(),
        updatedAt: clock.now(),
        version: 3,
      });
      expect((await memory.terms.get(ada, project.id, 2)).status).toBe('cancelled');
      expect(events('terms.cancelled').at(-1)?.payload).toMatchObject({
        version: 2,
        reason: 'project_completed',
      });
      expect(events('project.completed')).toEqual([{ type: 'project.completed', payload: {} }]);
    });

    it('is only for an active project', async () => {
      await expect(memory.lifecycle.complete(ada, project.id)).rejects.toMatchObject({
        code: 'project_forming',
      });
      await agree();
      await memory.lifecycle.activate(ada, project.id);
      await expect(memory.lifecycle.complete(grace, project.id)).rejects.toThrow(Forbidden);
    });

    it('leaves a done project read-only', async () => {
      await agree();
      await memory.lifecycle.activate(ada, project.id);
      await memory.lifecycle.complete(ada, project.id);
      const done = { code: 'project_done' };

      for (const work of [
        memory.lifecycle.complete(ada, project.id),
        memory.lifecycle.activate(ada, project.id),
        memory.projects.update(ada, project.id, 3, { title: 'Again' }),
        memory.terms.propose(ada, project.id, { deliverables: [], split: [] }),
        memory.members.leave(grace, project.id),
      ]) {
        await expect(work).rejects.toMatchObject(done);
      }
      // Reading still works.
      expect((await memory.projects.get(grace, project.id)).project.status).toBe('done');
      expect((await memory.agreements.current(grace, project.id)).version).toBe(1);
    });
  });
});
