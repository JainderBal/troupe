import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Conflict, Forbidden, InvalidState, NotFound, Validation } from '../domain/errors.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import { defaultSource, type SplitLine } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import {
  BACKING_SOURCE,
  campaignInput,
  launchCampaign,
  RELEASE_DATE,
} from '../testing/campaigns.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { ProposeInput } from './terms.js';

describe('TermsService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  /** Not in the project until a test adds them. */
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

  /** A split by actor: `[[ada, 6000], [grace, 4000]]`. */
  function split(...shares: [Actor, number][]): SplitLine[] {
    return shares.map(([actor, bps]) => ({ userId: actor.userId, kind: 'share' as const, bps }));
  }

  function terms(overrides: Partial<ProposeInput> = {}): ProposeInput {
    return {
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
      split: split([ada, 6_000], [grace, 4_000]),
      ...overrides,
    };
  }

  function events() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith('terms.'))
      .map(({ type, audience, payload }) => ({ type, audience, payload }));
  }

  const types = () => events().map(({ type }) => type);

  async function statusOf(version: number) {
    return (await memory.terms.get(ada, project.id, version)).status;
  }

  describe('propose', () => {
    it('proposes version 1, accepted by its proposer and open for everyone else', async () => {
      const proposal = await memory.terms.propose(grace, project.id, terms());

      expect(proposal).toMatchObject({
        projectId: project.id,
        version: 1,
        parentVersion: null,
        proposedBy: grace.userId,
        status: 'open',
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        notes: null,
        split: split([ada, 6_000], [grace, 4_000]),
        acceptances: [{ userId: grace.userId, acceptedAt: clock.now() }],
        closedAt: null,
      });
      expect(proposal.deliverables).toEqual([
        {
          key: expect.any(String) as string,
          userId: grace.userId,
          description: 'Edit the launch film',
          quantity: 1,
          dueDate: null,
        },
      ]);
      expect(events()).toEqual([
        {
          type: 'terms.proposed',
          audience: { kind: 'everyone' },
          payload: {
            proposalId: proposal.id,
            version: 1,
            parentVersion: null,
            supersededVersion: null,
          },
        },
      ]);
    });

    it('counters the open version, which it supersedes, keeping the deliverables it keeps', async () => {
      const first = await memory.terms.propose(grace, project.id, terms());
      const film = first.deliverables[0]!;
      clock.advance({ hours: 1 });

      const counter = await memory.terms.propose(ada, project.id, {
        ...terms({ split: split([ada, 5_000], [grace, 5_000]) }),
        basedOnVersion: 1,
        deliverables: [{ key: film.key, userId: grace.userId, description: film.description }],
      });

      expect(counter).toMatchObject({
        version: 2,
        parentVersion: 1,
        proposedBy: ada.userId,
        status: 'open',
        acceptances: [{ userId: ada.userId, acceptedAt: clock.now() }],
      });
      expect(counter.deliverables[0]?.key).toBe(film.key);
      expect(await memory.terms.get(grace, project.id, 1)).toMatchObject({
        status: 'superseded',
        closedAt: clock.now(),
      });
      expect(events().at(-1)?.payload).toMatchObject({ version: 2, supersededVersion: 1 });
    });

    it('keeps one proposal open: another must name it, as a counter-offer', async () => {
      await memory.terms.propose(grace, project.id, terms());

      const error = await memory.terms.propose(ada, project.id, terms()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Conflict);
      expect(error).toMatchObject({ code: 'proposal_open', details: { openVersion: 1 } });
    });

    it('refuses to answer a superseded version, or one that does not exist', async () => {
      await memory.terms.propose(grace, project.id, terms());
      await memory.terms.propose(ada, project.id, { ...terms(), basedOnVersion: 1 });

      const stale = memory.terms.propose(grace, project.id, { ...terms(), basedOnVersion: 1 });
      await expect(stale).rejects.toThrow(InvalidState);
      await expect(
        memory.terms.propose(grace, project.id, { ...terms(), basedOnVersion: 1 }),
      ).rejects.toMatchObject({ code: 'proposal_superseded' });
      await expect(
        memory.terms.propose(grace, project.id, { ...terms(), basedOnVersion: 9 }),
      ).rejects.toMatchObject({ code: 'proposal_not_found' });
    });

    it('starts again after a version closes, building on it if asked', async () => {
      const first = await memory.terms.propose(grace, project.id, terms());
      await memory.terms.decline(ada, project.id, 1);

      const fresh = await memory.terms.propose(ada, project.id, terms());
      expect(fresh).toMatchObject({ version: 2, parentVersion: null });
      await memory.terms.withdraw(ada, project.id, 2);

      const built = await memory.terms.propose(ada, project.id, {
        ...terms(),
        basedOnVersion: 1,
        deliverables: [{ ...first.deliverables[0]!, description: 'Edit the film, shorter' }],
      });
      expect(built).toMatchObject({ version: 3, parentVersion: 1 });
      expect(built.deliverables[0]?.key).toBe(first.deliverables[0]?.key);
      // A key from a version it does not build on is refused.
      await memory.terms.withdraw(ada, project.id, 3);
      await expect(
        memory.terms.propose(ada, project.id, {
          ...terms(),
          deliverables: [{ ...first.deliverables[0]! }],
        }),
      ).rejects.toMatchObject({ code: 'terms_invalid' });
    });

    it('agrees at once in a project of one', async () => {
      const solo = (await memory.projects.create(ada, { title: 'Solo' })).project;

      const proposal = await memory.terms.propose(ada, solo.id, {
        deliverables: [],
        split: split([ada, 10_000]),
      });

      expect(proposal).toMatchObject({ status: 'accepted', closedAt: clock.now() });
      expect(types()).toEqual(['terms.proposed', 'terms.accepted']);
    });

    it('checks the terms against the members', async () => {
      const error = await memory.terms
        .propose(grace, project.id, terms({ split: split([ada, 10_000]) }))
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Validation);
      expect(error).toMatchObject({
        code: 'terms_invalid',
        fieldErrors: [{ path: 'split', code: 'member_missing' }],
      });
      expect(events()).toEqual([]);
    });

    it('is for members on the web, in a project that is not done', async () => {
      await expect(memory.terms.propose(linus, project.id, terms())).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await expect(
        memory.terms.propose({ ...grace, via: 'claude_code' }, project.id, terms()),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      const current = await memory.projectRepository.get(project.id);
      await memory.projectRepository.update({ ...current!, status: 'done' });
      await expect(memory.terms.propose(grace, project.id, terms())).rejects.toMatchObject({
        code: 'project_done',
      });
    });
  });

  describe('accept', () => {
    it('records each member once; the last acceptance agrees on the terms, once', async () => {
      await addMember(memory, project.id, linus.userId);
      await memory.terms.propose(
        grace,
        project.id,
        terms({ split: split([ada, 5_000], [grace, 3_000], [linus, 2_000]) }),
      );

      clock.advance({ minutes: 1 });
      const half = await memory.terms.accept(ada, project.id, 1);
      expect(half.status).toBe('open');
      expect(half.acceptances.map(({ userId }) => userId)).toEqual([grace.userId, ada.userId]);
      expect((await memory.terms.accept(ada, project.id, 1)).status).toBe('open');
      clock.advance({ minutes: 5 });
      const agreed = await memory.terms.accept(linus, project.id, 1);

      expect(agreed).toMatchObject({ status: 'accepted', closedAt: clock.now() });
      expect(types()).toEqual([
        'terms.proposed',
        'terms.member_accepted',
        'terms.member_accepted',
        'terms.accepted',
      ]);
      expect(events().at(-1)).toEqual({
        type: 'terms.accepted',
        audience: { kind: 'everyone' },
        payload: { proposalId: agreed.id, version: 1 },
      });
      await expect(memory.terms.accept(grace, project.id, 1)).rejects.toMatchObject({
        code: 'proposal_accepted',
      });
    });

    it('makes everyone still joining a member, in the unit that agrees (#94)', async () => {
      const joining = await addMember(memory, project.id, linus.userId, 'joining');
      await memory.terms.propose(
        ada,
        project.id,
        terms({ split: split([ada, 5_000], [grace, 3_000], [linus, 2_000]) }),
      );
      // Someone joining answers the terms like everyone else.
      await memory.terms.accept(linus, project.id, 1);
      const tier = async () =>
        (await memory.membershipRepository.get(project.id, linus.userId))?.role;
      expect(await tier()).toBe('joining');

      // When the promotion fails, so does the agreement.
      const update = vi
        .spyOn(memory.membershipRepository, 'update')
        .mockRejectedValueOnce(new Error('the change failed'));
      await expect(memory.terms.accept(grace, project.id, 1)).rejects.toThrow('the change failed');
      update.mockRestore();
      expect([await statusOf(1), await tier()]).toEqual(['open', 'joining']);
      expect(await memory.agreementRepository.current(project.id)).toBeNull();

      clock.advance({ minutes: 1 });
      await memory.terms.accept(grace, project.id, 1);

      const agreement = await memory.agreementRepository.current(project.id);
      expect(await memory.membershipRepository.get(project.id, linus.userId)).toEqual({
        ...joining,
        role: 'member',
      });
      const joined = [...identity.store.table<OutboxEvent>('outbox_events').values()]
        .filter(({ type }) => type.startsWith('member.'))
        .map(({ type, actorId, audience, payload }) => ({ type, actorId, audience, payload }));
      expect(joined).toEqual([
        {
          type: 'member.joined',
          actorId: grace.userId,
          audience: { kind: 'everyone' },
          payload: { membershipId: joining.id, userId: linus.userId, agreementId: agreement!.id },
        },
      ]);
    });

    it('answers only the open version: accepting v1 while v2 is open is a 409', async () => {
      await memory.terms.propose(grace, project.id, terms());
      await memory.terms.propose(ada, project.id, { ...terms(), basedOnVersion: 1 });

      await expect(memory.terms.accept(grace, project.id, 1)).rejects.toMatchObject({
        code: 'proposal_superseded',
      });
      await expect(memory.terms.accept(grace, project.id, 3)).rejects.toThrow(NotFound);
      expect((await memory.terms.accept(grace, project.id, 2)).status).toBe('accepted');
    });

    it('refuses a proposal whose members changed behind its back', async () => {
      await memory.terms.propose(grace, project.id, terms());
      // Straight into the store: joining through an invitation would cancel the proposal.
      await addMember(memory, project.id, linus.userId);

      await expect(memory.terms.accept(ada, project.id, 1)).rejects.toMatchObject({
        code: 'proposal_outdated',
      });
    });
  });

  describe('decline and withdraw', () => {
    it('declines the open version for everyone; its proposer withdraws instead', async () => {
      await memory.terms.propose(grace, project.id, terms());
      await expect(memory.terms.decline(grace, project.id, 1)).rejects.toMatchObject({
        code: 'own_proposal',
      });

      const declined = await memory.terms.decline(ada, project.id, 1);

      expect(declined).toMatchObject({ status: 'declined', closedAt: clock.now() });
      expect(events().at(-1)).toEqual({
        type: 'terms.declined',
        audience: { kind: 'everyone' },
        payload: { proposalId: declined.id, version: 1, userId: ada.userId },
      });
      await expect(memory.terms.decline(ada, project.id, 1)).rejects.toMatchObject({
        code: 'proposal_declined',
      });
    });

    it('lets the proposer or an owner withdraw it, and no other member', async () => {
      await addMember(memory, project.id, linus.userId);
      const all = split([ada, 4_000], [grace, 3_000], [linus, 3_000]);
      await memory.terms.propose(grace, project.id, terms({ split: all }));

      await expect(memory.terms.withdraw(linus, project.id, 1)).rejects.toThrow(Forbidden);
      expect((await memory.terms.withdraw(grace, project.id, 1)).status).toBe('withdrawn');

      await memory.terms.propose(linus, project.id, terms({ split: all }));
      expect((await memory.terms.withdraw(ada, project.id, 2)).status).toBe('withdrawn');
      expect(types().filter((type) => type === 'terms.withdrawn')).toHaveLength(2);
    });

    it('tells strangers nothing about the terms', async () => {
      await memory.terms.propose(grace, project.id, terms());
      for (const work of [
        memory.terms.withdraw(linus, project.id, 1),
        memory.terms.decline(linus, project.id, 7),
        memory.terms.get(linus, project.id, 1),
      ]) {
        await expect(work).rejects.toMatchObject({ code: 'project_not_found' });
      }
    });
  });

  describe('when the members change', () => {
    it('cancels the open proposal in the unit where someone joins', async () => {
      const user = await identity.users.get(linus.userId);
      await identity.profiles.updateProfile(linus, user!.version, { handle: 'linus' });
      const invitation = await memory.invitations.create(ada, project.id, { handle: 'linus' });
      await memory.terms.propose(grace, project.id, terms());

      await memory.invitations.accept(linus, invitation.invitation.id);

      expect(await statusOf(1)).toBe('cancelled');
      expect(events().at(-1)).toEqual({
        type: 'terms.cancelled',
        audience: { kind: 'everyone' },
        payload: { proposalId: expect.any(String) as string, version: 1, reason: 'member_joined' },
      });
      // A new proposal must cover the new member.
      await expect(memory.terms.propose(grace, project.id, terms())).rejects.toMatchObject({
        code: 'terms_invalid',
      });
    });

    it('cancels it when someone leaves or is removed, and not when the change is refused', async () => {
      const linusMembership = await addMember(memory, project.id, linus.userId);
      const all = split([ada, 4_000], [grace, 3_000], [linus, 3_000]);
      await memory.terms.propose(grace, project.id, terms({ split: all }));

      // The last owner may not leave: nothing changes, and the proposal stays open.
      await expect(memory.members.leave(ada, project.id)).rejects.toMatchObject({
        code: 'last_owner',
      });
      expect(await statusOf(1)).toBe('open');

      await memory.members.remove(ada, project.id, linusMembership.id);
      expect(await statusOf(1)).toBe('cancelled');
      expect(events().at(-1)?.payload).toMatchObject({ version: 1, reason: 'member_left' });

      await memory.terms.propose(grace, project.id, terms());
      await memory.members.leave(grace, project.id);
      expect(await statusOf(2)).toBe('cancelled');
    });
    it("cancels it when a member's account is deleted", async () => {
      await memory.terms.propose(grace, project.id, terms());

      await identity.unitOfWork.run(() => memory.members.endForDeletedUser(grace.userId));

      expect(await statusOf(1)).toBe('cancelled');
      expect(events().at(-1)?.payload).toMatchObject({ version: 1, reason: 'member_left' });
    });
  });

  describe('money terms (#95)', () => {
    it('names the creator as the concept owner, or the proposer once the creator left', async () => {
      expect((await memory.terms.propose(grace, project.id, terms())).conceptOwnerId).toBe(
        ada.userId,
      );
      await memory.terms.withdraw(grace, project.id, 1);
      await addMember(memory, project.id, linus.userId, 'owner');
      await memory.members.leave(ada, project.id);

      const proposal = await memory.terms.propose(grace, project.id, {
        ...terms({ split: split([grace, 6_000], [linus, 4_000]) }),
        deliverables: [],
      });

      expect(proposal.conceptOwnerId).toBe(grace.userId);
    });

    it("drafts from each member's role offer, for anyone in the project to propose", async () => {
      const maya = await signIn('maya');
      const editor = await memory.roles.create(ada, project.id, {
        title: 'Editor',
        pay: { kind: 'share', bps: 1_500 },
      });
      const runner = await memory.roles.create(ada, project.id, {
        title: 'Runner',
        pay: { kind: 'fixed', cents: 20_000, currency: 'cad' },
      });
      await addMember(memory, project.id, linus.userId, 'joining', runner.id);
      await addMember(memory, project.id, maya.userId, 'joining', editor.id);

      const draft = await memory.terms.draft(maya, project.id);

      expect(draft).toMatchObject({
        split: [
          { userId: ada.userId, kind: 'share', bps: 4_250 },
          { userId: grace.userId, kind: 'share', bps: 4_250 },
          { userId: linus.userId, kind: 'fixed', cents: 20_000 },
          { userId: maya.userId, kind: 'share', bps: 1_500 },
        ],
        currency: 'cad',
        sources: [defaultSource()],
        conceptOwnerId: ada.userId,
      });
      // Proposed as it is, it is valid terms.
      expect(await memory.terms.propose(ada, project.id, draft)).toMatchObject({
        version: 1,
        split: draft.split,
        currency: 'cad',
      });
    });

    it("holds new terms to a launched campaign's currency, its source and a release date (#97, #99)", async () => {
      const first = await memory.terms.propose(ada, project.id, {
        deliverables: [],
        split: split([ada, 5_000], [grace, 5_000]),
        sources: [BACKING_SOURCE],
        releaseDate: RELEASE_DATE,
      });
      await memory.terms.accept(grace, project.id, first.version);
      await memory.lifecycle.activate(ada, project.id);
      await launchCampaign(memory, ada, project.id, campaignInput(clock.now()));
      const [backing] = (await memory.agreementRepository.current(project.id))!.sources;

      const broken: unknown = await memory.terms
        .propose(grace, project.id, {
          deliverables: [],
          split: split([ada, 5_000], [grace, 5_000]),
          currency: 'cad',
          sources: [{ label: 'Sales', kind: 'through_troupe' }],
        })
        .catch((error: unknown) => error);

      expect(broken).toBeInstanceOf(Validation);
      expect((broken as Validation).fieldErrors.map(({ path, code }) => [path, code])).toEqual([
        ['currency', 'currency_locked'],
        ['sources', 'source_locked'],
        ['releaseDate', 'release_date_locked'],
      ]);
      // Keeping all three, the rest may change: the release date too.
      expect(
        await memory.terms.propose(grace, project.id, {
          basedOnVersion: first.version,
          deliverables: [],
          split: split([ada, 6_000], [grace, 4_000]),
          sources: [{ key: backing!.key, label: 'Backers', kind: 'through_troupe' }],
          releaseDate: '2027-07-01',
        }),
      ).toMatchObject({ version: 2, currency: 'usd', releaseDate: '2027-07-01' });
    });

    it('keeps the draft from people outside the project', async () => {
      await expect(memory.terms.draft(linus, project.id)).rejects.toBeInstanceOf(NotFound);
    });
  });

  describe('reading', () => {
    it('lists versions newest first, a page at a time, to members only', async () => {
      await memory.terms.propose(grace, project.id, terms());
      await memory.terms.propose(ada, project.id, { ...terms(), basedOnVersion: 1 });
      await memory.terms.propose(grace, project.id, { ...terms(), basedOnVersion: 2 });

      const page = await memory.terms.list(grace, project.id, { limit: 2 });
      expect(page.items.map(({ version, status }) => [version, status])).toEqual([
        [3, 'open'],
        [2, 'superseded'],
      ]);
      const rest = await memory.terms.list(grace, project.id, {
        limit: 2,
        cursor: page.nextCursor,
      });
      expect(rest.items.map(({ version }) => version)).toEqual([1]);
      expect(rest.nextCursor).toBeNull();

      await expect(memory.terms.list(linus, project.id)).rejects.toThrow(NotFound);
      await expect(
        memory.terms.list(grace, project.id, { cursor: encodeCursor(['v1']) }),
      ).rejects.toMatchObject({ code: 'invalid_cursor' });
      await expect(memory.terms.get(grace, project.id, 4)).rejects.toMatchObject({
        code: 'proposal_not_found',
      });
    });

    it('diffs a version against the one it answers, or any other', async () => {
      const first = await memory.terms.propose(grace, project.id, terms());
      const film = first.deliverables[0]!;
      await memory.terms.propose(ada, project.id, {
        ...terms({ endDate: '2026-05-15', split: split([ada, 5_000], [grace, 5_000]) }),
        basedOnVersion: 1,
        deliverables: [
          { key: film.key, userId: grace.userId, description: film.description, quantity: 2 },
        ],
        currency: 'eur',
        // The default source, sent back with its key, stays the same source.
        sources: [defaultSource(), { label: 'Pre-orders', kind: 'through_troupe' }],
      });

      const diff = await memory.terms.diff(grace, project.id, 2);

      expect(diff).toMatchObject({
        fromVersion: 1,
        toVersion: 2,
        startDate: null,
        endDate: { from: '2026-04-30', to: '2026-05-15' },
        deliverables: [{ key: film.key, change: 'changed', fields: ['quantity'] }],
        split: [
          {
            userId: ada.userId,
            from: { kind: 'share', bps: 6_000 },
            to: { kind: 'share', bps: 5_000 },
          },
          {
            userId: grace.userId,
            from: { kind: 'share', bps: 4_000 },
            to: { kind: 'share', bps: 5_000 },
          },
        ],
        currency: { from: 'usd', to: 'eur' },
        sources: [
          {
            change: 'added',
            to: { label: 'Pre-orders', kind: 'through_troupe', receiverId: null },
          },
        ],
      });
      expect(await memory.terms.diff(grace, project.id, 1, 2)).toMatchObject({
        fromVersion: 2,
        toVersion: 1,
        endDate: { from: '2026-05-15', to: '2026-04-30' },
      });
      await expect(memory.terms.diff(grace, project.id, 1)).rejects.toMatchObject({
        code: 'diff_base_missing',
      });
    });
  });
});
