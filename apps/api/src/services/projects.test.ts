import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, Forbidden, InvalidState, NotFound, Validation } from '../domain/errors.js';
import { paymentMetadata } from '../domain/ledger.js';
import { type Action, ACTIONS } from '../domain/policies.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('ProjectService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;

  beforeEach(() => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
  });

  /** Signs the development user `name` in, creating them on first use. */
  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** A project owned by `owner`, with `members` in it as members. */
  async function project(owner: Actor, ...members: Actor[]): Promise<Project> {
    const { project: created } = await memory.projects.create(owner, { title: 'Spring launch' });
    for (const member of members) await addMember(memory, created.id, member.userId);
    return created;
  }

  async function setStatus(projectId: string, status: Project['status']): Promise<void> {
    const current = await memory.projectRepository.get(projectId);
    await memory.projectRepository.update({ ...current!, status });
  }

  function events(): Pick<OutboxEvent, 'type' | 'projectId' | 'audience' | 'payload'>[] {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith('project.'))
      .map(({ type, projectId, audience, payload }) => ({ type, projectId, audience, payload }));
  }

  describe('create', () => {
    it('creates a forming project owned by its creator, in their time zone', async () => {
      const ada = await signIn('ada');
      const { user } = await identity.profiles.me(ada);
      await identity.profiles.updateProfile(ada, user.version, { timezone: 'Europe/Paris' });

      const view = await memory.projects.create(ada, {
        title: ' Spring launch ',
        description: 'Two channels, one film.',
        pitchVideoUrl: 'https://example.com/pitch',
        plan: 'Week one: scripts.',
      });

      expect(view).toEqual({
        role: 'owner',
        project: {
          id: expect.any(String) as string,
          title: 'Spring launch',
          description: 'Two channels, one film.',
          pitchVideoUrl: 'https://example.com/pitch',
          plan: 'Week one: scripts.',
          timezone: 'Europe/Paris',
          status: 'forming',
          activatedAt: null,
          completedAt: null,
          cancelledAt: null,
          // The page starts as a draft (#90): no link until an owner opens it.
          pageStatus: 'draft',
          pageToken: null,
          pageOpenedAt: null,
          pageClosedAt: null,
          createdBy: ada.userId,
          createdAt: clock.now(),
          updatedAt: clock.now(),
          version: 1,
        },
      });
      expect(await memory.membershipRepository.get(view.project.id, ada.userId)).toMatchObject({
        role: 'owner',
      });
      expect(events()).toEqual([
        {
          type: 'project.created',
          projectId: view.project.id,
          audience: { kind: 'everyone' },
          payload: { title: 'Spring launch' },
        },
      ]);
      expect(logger.entries).toContainEqual(
        expect.objectContaining({ message: 'project created' }),
      );
    });

    it('takes a time zone given for the project over the creator’s', async () => {
      const { project: created } = await memory.projects.create(await signIn('ada'), {
        title: 'Launch',
        timezone: 'america/new_york',
      });
      expect(created.timezone).toBe('America/New_York');
    });

    it('refuses an agent, and fields that break the rules', async () => {
      const ada = await signIn('ada');
      await expect(memory.projects.create(agent(ada), { title: 'Launch' })).rejects.toThrow(
        Forbidden,
      );
      await expect(memory.projects.create(ada, { title: '' })).rejects.toThrow(Validation);
      expect(events()).toEqual([]);
    });

    it('refuses a deleted account', async () => {
      const ada = await signIn('ada');
      await identity.unitOfWork.run(() =>
        identity.users.anonymize('dev_ada', {
          id: '00000000-0000-7000-8000-0000000000ff',
          timezone: 'UTC',
          at: clock.now(),
        }),
      );
      await expect(memory.projects.create(ada, { title: 'Launch' })).rejects.toMatchObject({
        code: 'user_not_found',
      });
    });
  });

  describe('get and list', () => {
    it('shows a project to its members, with their role, and to nobody else', async () => {
      const [ada, grace, linus] = [
        await signIn('ada'),
        await signIn('grace'),
        await signIn('linus'),
      ];
      const created = await project(ada, grace);

      expect(await memory.projects.get(ada, created.id)).toEqual({
        project: created,
        role: 'owner',
      });
      expect((await memory.projects.get(grace, created.id)).role).toBe('member');
      expect((await memory.projects.get(agent(grace), created.id)).role).toBe('member');
      await expect(memory.projects.get(linus, created.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });

    it("lists the actor's projects newest first, a page at a time, by state", async () => {
      const [ada, grace] = [await signIn('ada'), await signIn('grace')];
      const first = await project(ada);
      const theirs = await project(grace, ada);
      const latest = await project(ada);
      await project(grace);
      await setStatus(latest.id, 'active');

      const page = await memory.projects.list(ada, { limit: 2 });
      expect(page.items.map(({ project: listed, role }) => [listed.id, role])).toEqual([
        [latest.id, 'owner'],
        [theirs.id, 'member'],
      ]);
      const rest = await memory.projects.list(ada, { limit: 2, cursor: page.nextCursor });
      expect(rest).toEqual({ items: [{ project: first, role: 'owner' }], nextCursor: null });

      const active = await memory.projects.list(ada, { status: 'active' });
      expect(active.items.map(({ project: listed }) => listed.id)).toEqual([latest.id]);
      expect((await memory.projects.list(await signIn('linus'))).items).toEqual([]);
    });

    it('leaves the plan out for someone still joining, in a read and in a list (#94)', async () => {
      const [ada, alan] = [await signIn('ada'), await signIn('alan')];
      const { project: created } = await memory.projects.create(ada, {
        title: 'Spring launch',
        description: 'Two channels, one film.',
        plan: 'Week one: scripts.',
      });
      await addMember(memory, created.id, alan.userId, 'joining');

      const hidden = { project: { ...created, plan: null }, role: 'joining' };
      expect(await memory.projects.get(alan, created.id)).toEqual(hidden);
      expect(await memory.projects.get(agent(alan), created.id)).toEqual(hidden);
      expect(await memory.projects.list(alan)).toEqual({ items: [hidden], nextCursor: null });
      const limited = { ...agent(alan), projectId: created.id };
      expect(await memory.projects.list(limited)).toEqual({ items: [hidden], nextCursor: null });
      expect((await memory.projects.get(ada, created.id)).project.plan).toBe('Week one: scripts.');
    });

    it('refuses a cursor it did not hand out', async () => {
      const ada = await signIn('ada');
      const forged = Buffer.from(JSON.stringify(['not-an-id'])).toString('base64url');
      await expect(memory.projects.list(ada, { cursor: forged })).rejects.toMatchObject({
        code: 'invalid_cursor',
      });
      const extra = Buffer.from(JSON.stringify([ada.userId, 1])).toString('base64url');
      await expect(memory.projects.list(ada, { cursor: extra })).rejects.toMatchObject({
        code: 'invalid_cursor',
      });
    });
  });

  describe('update', () => {
    it('lets an owner change the project as of the version they loaded', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      clock.advance({ minutes: 1 });

      const view = await memory.projects.update(ada, created.id, 1, {
        title: 'Summer launch',
        plan: null,
      });

      expect(view.project).toEqual({
        ...created,
        title: 'Summer launch',
        plan: null,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(await memory.projectRepository.get(created.id)).toEqual(view.project);
      expect(events().at(-1)).toEqual({
        type: 'project.updated',
        projectId: created.id,
        audience: { kind: 'everyone' },
        payload: { fields: ['title', 'plan'] },
      });
      await expect(
        memory.projects.update(ada, created.id, 1, { title: 'Again' }),
      ).rejects.toMatchObject({ code: 'stale_version', details: { currentVersion: 2 } });
    });

    it('refuses members, agents, strangers and done projects', async () => {
      const [ada, grace, linus] = [
        await signIn('ada'),
        await signIn('grace'),
        await signIn('linus'),
      ];
      const created = await project(ada, grace);
      const change = { title: 'Renamed' };

      await expect(memory.projects.update(grace, created.id, 1, change)).rejects.toMatchObject({
        code: 'not_allowed',
        details: { action: 'project.update' },
      });
      await expect(memory.projects.update(agent(ada), created.id, 1, change)).rejects.toMatchObject(
        { code: 'agent_not_allowed' },
      );
      await expect(memory.projects.update(linus, created.id, 1, change)).rejects.toThrow(NotFound);
      await setStatus(created.id, 'done');
      await expect(memory.projects.update(ada, created.id, 1, change)).rejects.toThrow(
        InvalidState,
      );
      expect((await memory.projectRepository.get(created.id))?.title).toBe('Spring launch');
    });

    it('checks the fields before it loads anything', async () => {
      const ada = await signIn('ada');
      await expect(
        memory.projects.update(ada, '00000000-0000-7000-8000-00000000abcd', 1, {
          timezone: 'Nowhere',
        }),
      ).rejects.toThrow(Validation);
    });
  });

  describe('delete', () => {
    it('deletes a forming project that only its owner is in, and tells the owner', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);

      await memory.projects.delete(ada, created.id);

      expect(await memory.projectRepository.get(created.id)).toBeNull();
      expect(await memory.membershipRepository.get(created.id, ada.userId)).toBeNull();
      expect(events().at(-1)).toEqual({
        type: 'project.deleted',
        projectId: created.id,
        audience: { kind: 'users', userIds: [ada.userId] },
        payload: { title: 'Spring launch' },
      });
      await expect(memory.projects.get(ada, created.id)).rejects.toThrow(NotFound);
    });

    it('keeps a project that has taken money, which Troupe keeps a record of (#39)', async () => {
      const ada = await signIn('ada');
      const created = await project(ada);
      const paid = memory.payments!.pay({
        amountCents: 2_500,
        metadata: paymentMetadata({
          projectId: created.id,
          kind: 'pledge',
          sourceKey: 'own_channels',
          originId: null,
          refCode: null,
        }),
      });
      await memory.ledger.recordPayment(paid.id);

      await expect(memory.projects.delete(ada, created.id)).rejects.toMatchObject({
        code: 'project_has_income',
      });
      expect(await memory.projectRepository.get(created.id)).not.toBeNull();
    });

    it('keeps a project others are in, or one that got going', async () => {
      const [ada, grace] = [await signIn('ada'), await signIn('grace')];
      const shared = await project(ada, grace);
      await expect(memory.projects.delete(ada, shared.id)).rejects.toThrow(Conflict);
      await expect(memory.projects.delete(ada, shared.id)).rejects.toMatchObject({
        code: 'project_has_members',
        details: { members: 2 },
      });
      await expect(memory.projects.delete(grace, shared.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });

      const active = await project(ada);
      await setStatus(active.id, 'active');
      await expect(memory.projects.delete(ada, active.id)).rejects.toMatchObject({
        code: 'project_not_forming',
      });
      await setStatus(active.id, 'done');
      await expect(memory.projects.delete(ada, active.id)).rejects.toMatchObject({
        code: 'project_done',
      });
      expect(await memory.projectRepository.get(shared.id)).not.toBeNull();
    });
  });

  describe('permissions', () => {
    it("lists the actor's role and what it allows right now", async () => {
      const [ada, grace] = [await signIn('ada'), await signIn('grace')];
      const created = await project(ada, grace);

      // An owner hands in only the work of tasks assigned to them (#33), escalates only their own
      // (#35), withdraws only the request to cancel they made (#99), proposes costs only for the
      // tasks they created (#42), shows a receipt only for the costs they buy (#44), and pays in or
      // cancels only the settle-ups they declared (#100).
      const ownersOwn: Action[] = [
        'submission.create',
        'submission.escalate',
        'message.edit',
        'cancel_request.withdraw',
        'cost.propose',
        'cost.receipt',
        'settle_up.pay',
        'settle_up.cancel',
      ];
      expect(await memory.projects.permissions(ada, created.id)).toEqual({
        role: 'owner',
        actions: ACTIONS.filter((action) => !ownersOwn.includes(action)),
        ownActions: ownersOwn,
      });
      expect(await memory.projects.permissions(grace, created.id)).toMatchObject({
        role: 'member',
        actions: [
          'project.read',
          'workspace.read',
          'project.leave',
          'kit.edit',
          'member.show',
          'member.hide',
          'invite.suggest',
          'terms.propose',
          'terms.respond',
          'task.create',
          'submission.agent_review',
          'task.propose',
          'note.add',
          'message.post',
          'chat.mark_read',
          'asset.add',
          'money.read',
          'campaign.read',
          'cancel_request.read',
          'cancel_request.decide',
          'cost.read',
          'cost.respond',
          'cost.remind',
          'payout.read',
          'payout.respond',
          'offer.read',
          'settle_up.read',
          'settle_up.declare',
        ],
      });
      // An owner's agent also reviews applicants (#96), and never decides on one; it keeps its
      // person's kit (#52), reviews teammates' work as advice (#35), reads the campaign (#97), the
      // money page (#41), the offers (#38), the settle-ups (#100) and costs, and reminds whoever
      // hasn't paid (#45).
      expect(await memory.projects.permissions(agent(ada), created.id)).toMatchObject({
        actions: [
          'project.read',
          'workspace.read',
          'kit.edit',
          'application.read',
          'application.note',
          'task.update',
          'submission.agent_review',
          'task.propose',
          'note.add',
          'message.post',
          'asset.add',
          'money.read',
          'campaign.read',
          'cost.read',
          'cost.remind',
          'offer.read',
          'settle_up.read',
        ],
      });
      // Someone still joining (#94): the project, its roles, members and terms, their kit (#52),
      // and leaving.
      const alan = await signIn('alan');
      await addMember(memory, created.id, alan.userId, 'joining');
      expect(await memory.projects.permissions(alan, created.id)).toEqual({
        role: 'joining',
        actions: [
          'project.read',
          'project.leave',
          'kit.edit',
          'member.hide',
          'terms.propose',
          'terms.respond',
        ],
        ownActions: ['terms.withdraw'],
      });
      await setStatus(created.id, 'done');
      // Reading, the campaign, a request to cancel and the costs too (#97, #99, #42), taking the
      // page (#90) or yourself off it (#92) out of reach, and the money, which still comes and goes
      // once the work is over (#39), is paid out by hand from then on (#40), comes from selling the
      // finished thing (#38), and is settled up by whoever it lands with (#100).
      expect(await memory.projects.permissions(ada, created.id)).toMatchObject({
        actions: [
          'project.read',
          'workspace.read',
          'page.read',
          'page.close',
          'application.read',
          'member.hide',
          'chat.mark_read',
          'money.read',
          'money.reconcile',
          'campaign.read',
          'cancel_request.read',
          'cost.read',
          'payout.read',
          'payout.propose',
          'payout.respond',
          'offer.read',
          'offer.edit',
          'offer.activate',
          'offer.archive',
          'settle_up.read',
          'settle_up.declare',
        ],
      });
    });
  });
});
