import { beforeEach, describe, expect, it } from 'vitest';
import { Forbidden, InvalidState, NotFound } from '../domain/errors.js';
import type { Actor } from '../domain/users.js';
import { UnitOfWorkRequiredError } from '../repositories/unit-of-work.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { assertWebActor } from './authz.js';

describe('Authz', () => {
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let projectId: string;

  beforeEach(async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    ada = await signIn('ada');
    grace = await signIn('grace');
    ({ id: projectId } = (await memory.projects.create(ada, { title: 'Launch' })).project);
    await addMember(memory, projectId, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  it('gives a member the project and their membership', async () => {
    const access = await memory.authz.access(grace, projectId);
    expect(access.project.id).toBe(projectId);
    expect(access.membership).toMatchObject({ userId: grace.userId, role: 'member' });
  });

  it('answers the same 404 for a stranger, a missing project and a malformed id', async () => {
    const linus = await signIn('linus');
    for (const [actor, id] of [
      [linus, projectId],
      [ada, '00000000-0000-7000-8000-00000000abcd'],
      [ada, 'not-a-uuid'],
    ] as const) {
      await expect(memory.authz.access(actor, id)).rejects.toThrow(NotFound);
      await expect(memory.authz.access(actor, id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    }
  });

  it('locks the project only inside a unit of work', async () => {
    await expect(memory.authz.access(ada, projectId, { forUpdate: true })).rejects.toThrow(
      UnitOfWorkRequiredError,
    );
    const access = await identity.unitOfWork.run(() =>
      memory.authz.access(ada, projectId, { forUpdate: true }),
    );
    expect(access.membership.role).toBe('owner');
  });

  it('refuses by role, by channel and once the project is done', async () => {
    await expect(memory.authz.require(grace, projectId, 'member.manage')).rejects.toThrow(
      Forbidden,
    );
    await expect(
      memory.authz.require({ ...ada, via: 'claude_code' }, projectId, 'terms.respond'),
    ).rejects.toMatchObject({ code: 'agent_not_allowed', details: { action: 'terms.respond' } });

    const project = await memory.projectRepository.get(projectId);
    await memory.projectRepository.update({ ...project!, status: 'done' });
    await expect(memory.authz.require(ada, projectId, 'member.manage')).rejects.toThrow(
      InvalidState,
    );
    expect((await memory.authz.require(grace, projectId, 'project.read')).project.status).toBe(
      'done',
    );
  });

  it('refuses agents changes outside any project', () => {
    expect(() => {
      assertWebActor(ada);
    }).not.toThrow();
    expect(() => {
      assertWebActor({ ...ada, via: 'claude_code' });
    }).toThrow(Forbidden);
  });
});
