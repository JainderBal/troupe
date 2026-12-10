import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import { MAX_ROLES, type NewRoleInput, type Role } from '../domain/roles.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

const CREDIT = { kind: 'credit' } as const;
const FIXED = { kind: 'fixed', cents: 20_000, currency: 'usd' } as const;

function share(bps: number) {
  return { kind: 'share', bps } as const;
}

/** The field errors' paths and codes a `role_invalid` refusal names. */
function invalid(...errors: [string, string][]) {
  return {
    code: 'role_invalid',
    fieldErrors: errors.map(([path, code]) => ({ path, code })),
  };
}

describe('RoleService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let linus: Actor;
  let spring: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    spring = await project(ada, grace);
  });

  /** Signs the development user `name` in, creating them on first use. */
  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** A project owned by `owner`, with `members`. */
  async function project(owner: Actor, ...members: Actor[]): Promise<string> {
    const { project: created } = await memory.projects.create(owner, { title: 'Spring launch' });
    for (const member of members) await addMember(memory, created.id, member.userId);
    return created.id;
  }

  async function setStatus(projectId: string, status: Project['status']): Promise<void> {
    const current = await memory.projectRepository.get(projectId);
    if (current === null) throw new Error('the project is gone');
    await memory.projectRepository.update({ ...current, status });
  }

  function open(input: Partial<NewRoleInput> = {}): Promise<Role> {
    return memory.roles.create(ada, spring, { title: 'Runner', pay: CREDIT, ...input });
  }

  async function titles(): Promise<string[]> {
    return (await memory.roles.list(ada, spring)).map(({ title }) => title);
  }

  /** The role events recorded so far, oldest first. */
  function events(): Pick<OutboxEvent, 'type' | 'audience' | 'payload'>[] {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith('role.'))
      .map(({ type, audience, payload }) => ({ type, audience, payload }));
  }

  const EVERYONE = { kind: 'everyone' };

  describe('create', () => {
    it('opens a role last in the list, and tells the project', async () => {
      const editor = await open({ title: 'Editor', pay: share(1_500), questions: ['Why us?'] });
      const runner = await open();

      expect(editor).toEqual({
        id: expect.any(String) as string,
        projectId: spring,
        title: 'Editor',
        description: null,
        pay: share(1_500),
        slots: 1,
        adultsOnly: true,
        inPerson: false,
        location: null,
        questions: ['Why us?'],
        videoRequired: true,
        status: 'open',
        position: expect.any(String) as string,
        createdAt: clock.now(),
        updatedAt: clock.now(),
        version: 1,
      });
      expect(runner.position > editor.position).toBe(true);
      expect(await memory.roles.list(ada, spring)).toEqual([editor, runner]);
      expect(events()).toEqual([
        {
          type: 'role.opened',
          audience: EVERYONE,
          payload: { roleId: editor.id, title: 'Editor' },
        },
        {
          type: 'role.opened',
          audience: EVERYONE,
          payload: { roleId: runner.id, title: 'Runner' },
        },
      ]);
    });

    it('lets only owners open roles, and only on the web', async () => {
      const input = { title: 'Runner', pay: CREDIT };

      await expect(memory.roles.create(grace, spring, input)).rejects.toMatchObject({
        code: 'not_allowed',
        details: { action: 'role.manage' },
      });
      await expect(memory.roles.create(agent(ada), spring, input)).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
      await expect(memory.roles.create(linus, spring, input)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      expect(await memory.roles.list(ada, spring)).toEqual([]);
    });

    it("keeps the open roles' shares within all of what the project makes", async () => {
      await open({ title: 'Director', pay: share(6_000) });
      const editors = await open({ title: 'Editors', pay: share(2_000), slots: 2 });
      await expect(open({ pay: share(1) })).rejects.toMatchObject(
        invalid(['pay.bps', 'shares_over_total']),
      );
      // Fixed amounts and credits are not shares.
      await open({ title: 'Grip', pay: FIXED });
      await open();

      // A closed role offers nothing, so its share is free for another, and it cannot reopen
      // while that one holds it.
      await memory.roles.close(ada, spring, editors.id);
      const colourist = await open({ title: 'Colourist', pay: share(4_000) });
      await expect(memory.roles.reopen(ada, spring, editors.id)).rejects.toMatchObject(
        invalid(['pay.bps', 'shares_over_total']),
      );
      await expect(
        memory.roles.update(ada, spring, colourist.id, 1, { slots: 2 }),
      ).rejects.toMatchObject(invalid(['pay.bps', 'shares_over_total']));
      await expect(
        memory.roles.update(ada, spring, colourist.id, 1, { pay: share(4_001) }),
      ).rejects.toMatchObject(invalid(['pay.bps', 'shares_over_total']));
      expect(await titles()).toEqual(['Director', 'Editors', 'Grip', 'Runner', 'Colourist']);
    });

    it(`keeps at most ${MAX_ROLES} roles, open or closed`, async () => {
      for (let n = 1; n <= MAX_ROLES; n += 1) {
        const role = await open({ title: `Role ${n}` });
        if (n % 2 === 0) await memory.roles.close(ada, spring, role.id);
      }

      await expect(open({ title: 'One too many' })).rejects.toMatchObject({
        code: 'too_many_roles',
      });
    });
  });

  describe('list', () => {
    it('lets members and their Claude Code read the roles, open and closed, in order', async () => {
      await open({ title: 'Editor', pay: share(1_500) });
      const runner = await open();
      await memory.roles.close(ada, spring, runner.id);
      const roles = await memory.roles.list(ada, spring);

      expect(roles.map(({ title, status }) => [title, status])).toEqual([
        ['Editor', 'open'],
        ['Runner', 'closed'],
      ]);
      expect(await memory.roles.list(grace, spring)).toEqual(roles);
      expect(await memory.roles.list(agent(grace), spring)).toEqual(roles);
      await expect(memory.roles.list(linus, spring)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });
  });

  describe('update', () => {
    it('changes a role as of its version, and tells the project what changed', async () => {
      const runner = await open();
      const later = clock.advance({ hours: 1 });

      const paid = await memory.roles.update(ada, spring, runner.id, 1, {
        title: 'Runner',
        pay: { kind: 'fixed', cents: 15_000, currency: 'EUR' },
        inPerson: true,
        location: ' Leeds ',
      });

      expect(paid).toEqual({
        ...runner,
        pay: { kind: 'fixed', cents: 15_000, currency: 'eur' },
        adultsOnly: true,
        inPerson: true,
        location: 'Leeds',
        updatedAt: later,
        version: 2,
      });
      expect(await memory.roles.list(grace, spring)).toEqual([paid]);
      expect(events().at(-1)).toEqual({
        type: 'role.updated',
        audience: EVERYONE,
        payload: {
          roleId: runner.id,
          title: 'Runner',
          fields: ['pay', 'adultsOnly', 'inPerson', 'location'],
        },
      });
      await expect(
        memory.roles.update(ada, spring, runner.id, 1, { title: 'Stale' }),
      ).rejects.toMatchObject({ code: 'stale_version', details: { currentVersion: 2 } });
    });

    it('leaves a role at its version, and records nothing, when nothing changes', async () => {
      const runner = await open({ questions: ['Why us?'] });

      expect(
        await memory.roles.update(ada, spring, runner.id, 1, {
          title: ' Runner ',
          pay: CREDIT,
          questions: ['Why us?'],
        }),
      ).toEqual(runner);
      expect(events().map(({ type }) => type)).toEqual(['role.opened']);
    });

    it('keeps a paid or in-person role for adults, and an in-person role somewhere', async () => {
      const editor = await open({ title: 'Editor', pay: share(1_500) });
      const runner = await open({ inPerson: true, location: 'Leeds' });

      await expect(
        memory.roles.update(ada, spring, editor.id, 1, { adultsOnly: false }),
      ).rejects.toMatchObject(invalid(['adultsOnly', 'adults_only_required']));
      await expect(
        memory.roles.update(ada, spring, runner.id, 1, { location: null }),
      ).rejects.toMatchObject(invalid(['location', 'location_required']));
      // Once it neither pays nor needs anyone in person, an owner may open it to everyone.
      const credited = await memory.roles.update(ada, spring, editor.id, 1, { pay: CREDIT });
      expect(credited).toMatchObject({ pay: CREDIT, adultsOnly: true, version: 2 });
      expect(
        await memory.roles.update(ada, spring, editor.id, 2, { adultsOnly: false }),
      ).toMatchObject({ adultsOnly: false, version: 3 });
    });

    it('finds a role only in its own project', async () => {
      const autumn = await project(ada);
      const runner = await open();

      for (const [projectId, roleId] of [
        [autumn, runner.id],
        [spring, 'not-a-role'],
        [spring, autumn],
      ] as const) {
        await expect(
          memory.roles.update(ada, projectId, roleId, 1, { title: 'Grip' }),
        ).rejects.toMatchObject({ code: 'role_not_found' });
        await expect(memory.roles.close(ada, projectId, roleId)).rejects.toMatchObject({
          code: 'role_not_found',
        });
        await expect(memory.roles.move(ada, projectId, roleId, null)).rejects.toMatchObject({
          code: 'role_not_found',
        });
      }
    });
  });

  describe('close and reopen', () => {
    it('closes a role and opens it again, telling the project each time once', async () => {
      const runner = await open();
      const later = clock.advance({ hours: 1 });

      const closed = await memory.roles.close(ada, spring, runner.id);
      expect(closed).toEqual({ ...runner, status: 'closed', updatedAt: later, version: 2 });
      expect(await memory.roles.close(ada, spring, runner.id)).toEqual(closed);
      const reopened = await memory.roles.reopen(ada, spring, runner.id);
      expect(reopened).toEqual({ ...runner, updatedAt: later, version: 3 });
      expect(await memory.roles.reopen(ada, spring, runner.id)).toEqual(reopened);

      const payload = { roleId: runner.id, title: 'Runner' };
      expect(events()).toEqual([
        { type: 'role.opened', audience: EVERYONE, payload },
        { type: 'role.closed', audience: EVERYONE, payload },
        { type: 'role.opened', audience: EVERYONE, payload },
      ]);
    });
  });

  describe('move', () => {
    it('puts a role after another, or first, and leaves one already there as it is', async () => {
      const director = await open({ title: 'Director' });
      const editor = await open({ title: 'Editor' });
      const runner = await open({ title: 'Runner' });

      expect(await memory.roles.move(ada, spring, runner.id, null)).toMatchObject({ version: 2 });
      expect(await titles()).toEqual(['Runner', 'Director', 'Editor']);
      await memory.roles.move(ada, spring, runner.id, editor.id);
      expect(await titles()).toEqual(['Director', 'Editor', 'Runner']);
      await memory.roles.move(ada, spring, director.id, editor.id);
      expect(await titles()).toEqual(['Editor', 'Director', 'Runner']);

      const inPlace = await memory.roles.move(ada, spring, director.id, editor.id);
      expect(inPlace).toMatchObject({ version: 2 });
      expect(await memory.roles.move(ada, spring, editor.id, null)).toMatchObject({ version: 1 });
      expect(events().filter(({ type }) => type === 'role.reordered')).toEqual([
        { type: 'role.reordered', audience: EVERYONE, payload: { roleId: runner.id } },
        { type: 'role.reordered', audience: EVERYONE, payload: { roleId: runner.id } },
        { type: 'role.reordered', audience: EVERYONE, payload: { roleId: director.id } },
      ]);
    });

    it("puts a role only after another of the project's roles", async () => {
      const autumn = await project(ada);
      const elsewhere = await memory.roles.create(ada, autumn, { title: 'Grip', pay: CREDIT });
      const runner = await open();

      for (const afterId of [runner.id, elsewhere.id]) {
        await expect(memory.roles.move(ada, spring, runner.id, afterId)).rejects.toMatchObject(
          invalid(['afterId', 'position_invalid']),
        );
      }
    });
  });

  describe('permissions', () => {
    it('lets members read roles but not change them, and Claude Code change none', async () => {
      const runner = await open();
      const changes: ((actor: Actor) => Promise<unknown>)[] = [
        (actor) => memory.roles.update(actor, spring, runner.id, 1, { title: 'Grip' }),
        (actor) => memory.roles.close(actor, spring, runner.id),
        (actor) => memory.roles.reopen(actor, spring, runner.id),
        (actor) => memory.roles.move(actor, spring, runner.id, null),
      ];

      for (const change of changes) {
        await expect(change(grace)).rejects.toMatchObject({
          code: 'not_allowed',
          details: { action: 'role.manage' },
        });
        await expect(change(agent(ada))).rejects.toMatchObject({ code: 'agent_not_allowed' });
        await expect(change(linus)).rejects.toMatchObject({ code: 'project_not_found' });
      }
      expect(await memory.roles.list(grace, spring)).toEqual([runner]);
    });

    it('still lists the roles of a done project, and changes none', async () => {
      const runner = await open();
      await setStatus(spring, 'done');
      const changes: (() => Promise<unknown>)[] = [
        () => open({ title: 'Grip' }),
        () => memory.roles.update(ada, spring, runner.id, 1, { title: 'Grip' }),
        () => memory.roles.close(ada, spring, runner.id),
        () => memory.roles.reopen(ada, spring, runner.id),
        () => memory.roles.move(ada, spring, runner.id, null),
      ];

      for (const change of changes) {
        await expect(change()).rejects.toMatchObject({ code: 'project_done' });
      }
      expect(await memory.roles.list(grace, spring)).toEqual([runner]);
    });
  });
});
