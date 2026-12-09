import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, Forbidden, NotFound, Validation } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('MembershipService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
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
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** Adds the actor as a member and returns their membership id. */
  async function join(actor: Actor, role: 'owner' | 'member' = 'member'): Promise<string> {
    return (await addMember(memory, project.id, actor.userId, role)).id;
  }

  async function membershipOf(actor: Actor) {
    return memory.membershipRepository.get(project.id, actor.userId);
  }

  async function roles(): Promise<[string, string][]> {
    const listed = await memory.members.list(ada, project.id);
    return listed.map(({ membership, user }) => [user.displayName, membership.role]);
  }

  function memberEvents() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith('member.'))
      .map(({ type, audience, payload }) => ({ type, audience, payload }));
  }

  describe('list', () => {
    it('lists current members with their users, earliest joined first, to members only', async () => {
      await join(grace);
      expect(await roles()).toEqual([
        ['ada', 'owner'],
        ['grace', 'member'],
      ]);
      await expect(memory.members.list(linus, project.id)).rejects.toThrow(NotFound);
    });
  });

  describe('changeRole', () => {
    it('lets an owner make a member an owner, and back', async () => {
      const graceId = await join(grace);

      const promoted = await memory.members.changeRole(ada, project.id, graceId, 'owner');
      expect(promoted.membership.role).toBe('owner');
      expect(promoted.user.id).toBe(grace.userId);
      await memory.members.changeRole(ada, project.id, graceId, 'member');

      expect(await roles()).toEqual([
        ['ada', 'owner'],
        ['grace', 'member'],
      ]);
      expect(memberEvents()).toEqual([
        {
          type: 'member.role_changed',
          audience: { kind: 'everyone' },
          payload: { membershipId: graceId, userId: grace.userId, from: 'member', to: 'owner' },
        },
        expect.objectContaining({ payload: expect.objectContaining({ to: 'member' }) as unknown }),
      ]);
    });

    it('changes nothing, and records nothing, when the role is already that', async () => {
      const graceId = await join(grace);
      expect(
        (await memory.members.changeRole(ada, project.id, graceId, 'member')).membership.role,
      ).toBe('member');
      expect(memberEvents()).toEqual([]);
    });

    it('never lets the last owner step down', async () => {
      const adaId = (await membershipOf(ada))!.id;
      await expect(memory.members.changeRole(ada, project.id, adaId, 'member')).rejects.toThrow(
        Conflict,
      );
      await expect(
        memory.members.changeRole(ada, project.id, adaId, 'member'),
      ).rejects.toMatchObject({
        code: 'last_owner',
      });

      await join(grace, 'owner');
      await memory.members.changeRole(ada, project.id, adaId, 'member');
      expect(await roles()).toEqual([
        ['ada', 'member'],
        ['grace', 'owner'],
      ]);
    });

    it('leaves someone still joining to the terms (#94)', async () => {
      const linusId = (await addMember(memory, project.id, linus.userId, 'joining')).id;
      for (const role of ['owner', 'member'] as const) {
        await expect(
          memory.members.changeRole(ada, project.id, linusId, role),
        ).rejects.toMatchObject({ code: 'member_joining' });
      }
      expect(await roles()).toEqual([
        ['ada', 'owner'],
        ['linus', 'joining'],
      ]);
    });

    it('is for owners only, and on members of this project', async () => {
      const graceId = await join(grace);
      await expect(memory.members.changeRole(grace, project.id, graceId, 'owner')).rejects.toThrow(
        Forbidden,
      );
      for (const id of ['00000000-0000-7000-8000-00000000abcd', 'not-an-id']) {
        await expect(memory.members.changeRole(ada, project.id, id, 'owner')).rejects.toMatchObject(
          {
            code: 'member_not_found',
          },
        );
      }
    });
  });

  describe('remove and leave', () => {
    it('lets an owner remove a member, who is told and keeps their row', async () => {
      const graceId = await join(grace);
      clock.advance({ minutes: 5 });

      await memory.members.remove(ada, project.id, graceId);

      expect(await roles()).toEqual([['ada', 'owner']]);
      expect(identity.store.table('project_members').get(graceId)).toMatchObject({
        leftAt: clock.now(),
      });
      expect(memberEvents()).toEqual([
        {
          type: 'member.left',
          audience: { kind: 'users', userIds: [grace.userId, ada.userId] },
          payload: { membershipId: graceId, userId: grace.userId, reason: 'removed' },
        },
      ]);
      await expect(memory.projects.get(grace, project.id)).rejects.toThrow(NotFound);
    });

    it('refuses members, and removing the last owner', async () => {
      const graceId = await join(grace);
      const adaId = (await membershipOf(ada))!.id;
      await expect(memory.members.remove(grace, project.id, adaId)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(memory.members.remove(ada, project.id, adaId)).rejects.toMatchObject({
        code: 'last_owner',
      });
      expect(await membershipOf(grace)).toMatchObject({ id: graceId });
    });

    it('counts removing yourself as leaving', async () => {
      await join(grace, 'owner');
      const adaId = (await membershipOf(ada))!.id;
      await memory.members.remove(ada, project.id, adaId);
      expect(memberEvents().at(-1)?.payload).toMatchObject({ reason: 'left' });
    });

    it('lets a member leave, but not the last owner', async () => {
      await join(grace);
      await memory.members.leave(grace, project.id);
      expect(await roles()).toEqual([['ada', 'owner']]);
      expect(memberEvents().at(-1)?.payload).toMatchObject({
        userId: grace.userId,
        reason: 'left',
      });

      await expect(memory.members.leave(ada, project.id)).rejects.toMatchObject({
        code: 'last_owner',
      });
      await expect(memory.members.leave(grace, project.id)).rejects.toThrow(NotFound);
    });

    it('keeps the members of a done project', async () => {
      await join(grace);
      await memory.projectRepository.update({ ...project, status: 'done' });
      await expect(memory.members.leave(grace, project.id)).rejects.toMatchObject({
        code: 'project_done',
      });
    });
  });

  describe('transferOwnership', () => {
    it('makes the member an owner and the actor a member, in one step', async () => {
      const graceId = await join(grace);

      const members = await memory.members.transferOwnership(ada, project.id, graceId);

      expect(members.map(({ membership }) => membership.role)).toEqual(['member', 'owner']);
      expect(memberEvents().map(({ payload }) => [payload.userId, payload.to])).toEqual([
        [grace.userId, 'owner'],
        [ada.userId, 'member'],
      ]);
    });

    it('only steps the actor down when the member already owns it', async () => {
      const graceId = await join(grace, 'owner');
      await memory.members.transferOwnership(ada, project.id, graceId);
      expect(memberEvents()).toHaveLength(1);
      expect(await roles()).toEqual([
        ['ada', 'member'],
        ['grace', 'owner'],
      ]);
    });

    it('refuses handing the project to yourself, or to someone not in it', async () => {
      const adaId = (await membershipOf(ada))!.id;
      await expect(memory.members.transferOwnership(ada, project.id, adaId)).rejects.toThrow(
        Validation,
      );
      await expect(
        memory.members.transferOwnership(ada, project.id, '00000000-0000-7000-8000-00000000abcd'),
      ).rejects.toMatchObject({ code: 'member_not_found' });
    });

    it('refuses handing the project to someone still joining: its owner sees the plan (#94)', async () => {
      const linusId = (await addMember(memory, project.id, linus.userId, 'joining')).id;
      await expect(
        memory.members.transferOwnership(ada, project.id, linusId),
      ).rejects.toMatchObject({ code: 'member_joining' });
      expect(await roles()).toEqual([
        ['ada', 'owner'],
        ['linus', 'joining'],
      ]);
    });
  });

  describe('showOnPage', () => {
    it('lets a member put themselves on the project page and take themselves off it', async () => {
      const graceId = await join(grace);

      const shown = await memory.members.showOnPage(grace, project.id, true);
      expect(shown.membership).toMatchObject({ id: graceId, showOnPage: true });
      expect(shown.user.id).toBe(grace.userId);
      const hidden = await memory.members.showOnPage(grace, project.id, false);
      expect(hidden.membership.showOnPage).toBe(false);

      const payload = { membershipId: graceId, userId: grace.userId };
      expect(memberEvents()).toEqual([
        { type: 'member.page_shown', audience: { kind: 'everyone' }, payload },
        { type: 'member.page_hidden', audience: { kind: 'everyone' }, payload },
      ]);
    });

    it('changes nothing and records nothing when the choice is already made', async () => {
      await join(grace);
      await memory.members.showOnPage(grace, project.id, false);
      await memory.members.showOnPage(grace, project.id, true);
      await memory.members.showOnPage(grace, project.id, true);

      expect(memberEvents().map(({ type }) => type)).toEqual(['member.page_shown']);
      expect(await membershipOf(grace)).toMatchObject({ showOnPage: true });
    });

    it("changes only the caller's own choice", async () => {
      await join(grace);
      await memory.members.showOnPage(ada, project.id, true);

      expect(await membershipOf(ada)).toMatchObject({ showOnPage: true });
      expect(await membershipOf(grace)).toMatchObject({ showOnPage: false });
    });

    it('lets members leave the page of a done project, but not join it', async () => {
      await join(grace);
      await memory.members.showOnPage(grace, project.id, true);
      await memory.projectRepository.update({ ...project, status: 'done' });

      await expect(memory.members.showOnPage(grace, project.id, false)).resolves.toMatchObject({
        membership: { showOnPage: false },
      });
      await expect(memory.members.showOnPage(grace, project.id, true)).rejects.toMatchObject({
        code: 'project_done',
      });
    });

    it("refuses someone's Claude Code, and anyone outside the project", async () => {
      await join(grace);
      for (const show of [true, false]) {
        await expect(
          memory.members.showOnPage({ ...grace, via: 'claude_code' }, project.id, show),
        ).rejects.toMatchObject({ code: 'agent_not_allowed' });
        await expect(memory.members.showOnPage(linus, project.id, show)).rejects.toThrow(NotFound);
      }
      expect(memberEvents()).toEqual([]);
    });
  });

  describe('referral', () => {
    it('gives each member their own code, the same every time', async () => {
      await join(grace);
      const adas = await memory.members.referral(ada, project.id);
      const graces = await memory.members.referral(grace, project.id);
      expect(adas.refCode).toMatch(/^[23456789A-HJKMNP-TV-Z]{8}$/);
      expect(graces.refCode).not.toBe(adas.refCode);
      expect(await memory.members.referral(ada, project.id)).toEqual(adas);
      await expect(memory.members.referral(linus, project.id)).rejects.toThrow(NotFound);
    });
  });

  describe('endForDeletedUser', () => {
    it('ends every membership, handing a project with no owner left to its earliest member', async () => {
      const lateMember = await signIn('late');
      await addMember(memory, project.id, lateMember.userId);
      clock.advance({ minutes: 1 });
      await join(grace);
      const { project: shared } = await memory.projects.create(linus, { title: 'Linus’s' });
      await addMember(memory, shared.id, ada.userId);

      await identity.unitOfWork.run(() => memory.members.endForDeletedUser(ada.userId));

      expect(
        (await memory.members.list(grace, project.id)).map(({ user, membership }) => [
          user.displayName,
          membership.role,
        ]),
      ).toEqual([
        ['late', 'owner'],
        ['grace', 'member'],
      ]);
      expect(await memory.membershipRepository.listForUser(ada.userId)).toEqual([]);
      expect(await memory.membershipRepository.countOwners(shared.id)).toBe(1);
      const left = memberEvents().filter(({ type }) => type === 'member.left');
      expect(left.map(({ payload }) => payload.reason)).toEqual([
        'account_deleted',
        'account_deleted',
      ]);
      // Troupe ended them for the deleted account, and handed the project over itself.
      const outbox = [...identity.store.table<OutboxEvent>('outbox_events').values()];
      expect(
        outbox
          .filter(({ type }) => type === 'member.left' || type === 'member.role_changed')
          .map(({ type, actorId, via }) => [type, actorId, via]),
      ).toEqual([
        ['member.left', ada.userId, 'system'],
        ['member.role_changed', ada.userId, 'system'],
        ['member.left', ada.userId, 'system'],
      ]);
    });

    it('hands the project to a member before someone still joining, else to them (#94)', async () => {
      await addMember(memory, project.id, linus.userId, 'joining');
      clock.advance({ minutes: 1 });
      await join(grace);
      const { project: picked } = await memory.projects.create(ada, { title: 'Picked' });
      await addMember(memory, picked.id, linus.userId, 'joining');

      await identity.unitOfWork.run(() => memory.members.endForDeletedUser(ada.userId));

      const tiers = async (projectId: string) =>
        (await memory.membershipRepository.list(projectId)).map(({ user, membership }) => [
          user.displayName,
          membership.role,
        ]);
      expect(await tiers(project.id)).toEqual([
        ['linus', 'joining'],
        ['grace', 'owner'],
      ]);
      // A project always has an owner, even when only someone joining is left.
      expect(await tiers(picked.id)).toEqual([['linus', 'owner']]);
    });

    it('leaves a project with nobody in it when its only member is deleted', async () => {
      await identity.unitOfWork.run(() => memory.members.endForDeletedUser(ada.userId));
      expect(await memory.membershipRepository.count(project.id)).toBe(0);
      expect(await memory.projectRepository.get(project.id)).not.toBeNull();
    });
  });
});
