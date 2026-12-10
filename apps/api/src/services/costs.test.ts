import { beforeEach, describe, expect, it } from 'vitest';
import { type CostShareInput, DEFAULT_COST_MAX_CENTS } from '../domain/costs.js';
import { Conflict, Forbidden, InvalidState, NotFound, Validation } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { CostProposalInput } from './costs.js';

/** An id no cost or task has. */
const UNKNOWN = '00000000-0000-7000-8000-000000000000';
const DAY = 24 * 60 * 60_000;

describe('CostService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** A member, who created the task. */
  let grace: Actor;
  /** A member. */
  let linus: Actor;
  /** Still joining, in some tests. */
  let alan: Actor;
  /** In no project. */
  let margaret: Actor;
  let project: Project;
  /** Grace's task: booking the studio. */
  let task: Task;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus, alan, margaret] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('linus'),
      await signIn('alan'),
      await signIn('margaret'),
    ];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across three channels.',
      timezone: 'UTC',
    }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, linus.userId);
    await agree([grace, linus]);
    await memory.lifecycle.activate(ada, project.id);
    task = await memory.tasks.create(grace, project.id, { title: 'Book the studio' });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function agent(actor: Actor): Actor {
    return { userId: actor.userId, via: 'claude_code', projectId: project.id };
  }

  /** Ada proposes terms naming `members` besides her, in `currency`, and all of them accept. */
  async function agree(members: readonly Actor[], currency?: string): Promise<void> {
    const share = Math.floor(10_000 / (members.length + 1));
    const current = await memory.agreementRepository.current(project.id);
    const proposal = await memory.terms.propose(ada, project.id, {
      ...(current === null ? {} : { basedOnVersion: current.proposalVersion }),
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 10_000 - share * members.length },
        ...members.map(({ userId }) => ({ userId, bps: share })),
      ],
      ...(currency === undefined ? {} : { currency }),
    });
    for (const member of members) await memory.terms.accept(member, project.id, proposal.version);
  }

  /** The error `work` fails with. */
  async function failure(work: () => Promise<unknown>): Promise<unknown> {
    try {
      await work();
    } catch (error) {
      return error;
    }
    throw new Error('It did not fail.');
  }

  /** A third each of $300, in the order everyone joined. */
  function thirds(): CostShareInput[] {
    return [ada, grace, linus].map(({ userId }) => ({ userId, amountCents: 10_000 }));
  }

  /** $300 for the studio, two weeks to pay, a third each. */
  function proposal(overrides: Partial<CostProposalInput> = {}): CostProposalInput {
    return {
      taskId: task.id,
      purpose: 'Studio rental',
      totalCents: 30_000,
      deadline: new Date(clock.now().getTime() + 14 * DAY),
      shares: thirds(),
      ...overrides,
    };
  }

  /** Grace proposes the studio's cost. */
  async function propose(overrides: Partial<CostProposalInput> = {}) {
    return (await memory.costs.propose(grace, project.id, proposal(overrides))).cost;
  }

  /** Grace proposes it, and Ada and Linus approve it. */
  async function approvedCost() {
    const cost = await propose();
    clock.advance({ seconds: 1 });
    await memory.costs.approve(ada, project.id, cost.id, { version: 1 });
    clock.advance({ seconds: 1 });
    return (await memory.costs.approve(linus, project.id, cost.id, { version: 1 })).cost;
  }

  async function costNow(costId: string) {
    return (await memory.costRepository.get(project.id, costId))!;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  describe('propose', () => {
    it("proposes what the task's work costs, approved by whoever proposed it", async () => {
      const { cost, awaiting } = await memory.costs.propose(grace, project.id, proposal());
      expect(cost).toMatchObject({
        projectId: project.id,
        taskId: task.id,
        proposedBy: grace.userId,
        purpose: 'Studio rental',
        totalCents: 30_000,
        currency: 'usd',
        buyerId: grace.userId,
        receiptRequired: true,
        shares: thirds(),
        version: 1,
        versionBy: grace.userId,
        approvals: [{ userId: grace.userId, at: clock.now() }],
        status: 'open',
      });
      expect(awaiting).toEqual([ada.userId, linus.userId]);
      expect(await costNow(cost.id)).toEqual(cost);
      expect(events('cost.proposed')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            taskId: task.id,
            version: 1,
            totalCents: 30_000,
            currency: 'usd',
          },
        },
      ]);
      expect(events('cost.approved')).toEqual([]);
    });

    it("waits for its proposer's own approval, by hand, when their Claude Code proposes it (#45)", async () => {
      const { cost, awaiting } = await memory.costs.propose(agent(grace), project.id, proposal());
      expect(cost).toMatchObject({
        proposedBy: grace.userId,
        versionBy: grace.userId,
        approvals: [],
        status: 'open',
      });
      expect(awaiting).toEqual([ada.userId, grace.userId, linus.userId]);
      expect(events('cost.proposed').map(({ actorId, via }) => ({ actorId, via }))).toEqual([
        { actorId: grace.userId, via: 'claude_code' },
      ]);
      expect((await memory.costs.history(ada, project.id, cost.id)).map(({ by }) => by)).toEqual([
        { userId: grace.userId, via: 'claude_code' },
      ]);
      // Her Claude Code approves nothing: she does, by hand.
      const byAgent = await failure(() =>
        memory.costs.approve(agent(grace), project.id, cost.id, { version: 1 }),
      );
      expect(byAgent).toBeInstanceOf(Forbidden);
      expect(byAgent).toMatchObject({ code: 'agent_not_allowed' });
      clock.advance({ seconds: 1 });
      const approved = await memory.costs.approve(grace, project.id, cost.id, { version: 1 });
      expect(approved.cost.approvals).toEqual([{ userId: grace.userId, at: clock.now() }]);
      expect(approved.awaiting).toEqual([ada.userId, linus.userId]);
    });

    it('takes the currency of the agreement in force', async () => {
      await agree([grace, linus], 'cad');
      expect((await propose()).currency).toBe('cad');
    });

    it("is for the task's creator alone, or their own Claude Code", async () => {
      // Owners too propose only for the tasks they created, and so do their agents (#45).
      for (const someone of [ada, linus, agent(ada)]) {
        expect(await failure(() => memory.costs.propose(someone, project.id, proposal()))).toEqual(
          expect.objectContaining({ code: 'not_allowed' }),
        );
      }
      await addMember(memory, project.id, alan.userId, 'joining');
      // Someone still joining learns nothing of the tasks, even whether one exists.
      expect(
        await failure(() => memory.costs.propose(alan, project.id, proposal({ taskId: UNKNOWN }))),
      ).toEqual(expect.objectContaining({ code: 'not_allowed' }));
      const stranger = await failure(() => memory.costs.propose(margaret, project.id, proposal()));
      expect(stranger).toBeInstanceOf(NotFound);
      expect(stranger).toMatchObject({ code: 'project_not_found' });
      const noTask = await failure(() => propose({ taskId: UNKNOWN }));
      expect(noTask).toBeInstanceOf(NotFound);
      expect(noTask).toMatchObject({ code: 'task_not_found' });
    });

    it('waits for the project to be active, and refuses one that is done', async () => {
      const { project: forming } = await memory.projects.create(ada, {
        title: 'Next one',
        description: 'Still forming.',
        timezone: 'UTC',
      });
      await addMember(memory, forming.id, grace.userId);
      const early = await memory.tasks.create(grace, forming.id, { title: 'Scout places' });
      const refused = await failure(() =>
        memory.costs.propose(grace, forming.id, proposal({ taskId: early.id })),
      );
      expect(refused).toBeInstanceOf(InvalidState);
      expect(refused).toMatchObject({ code: 'project_forming', details: { status: 'forming' } });
      await memory.lifecycle.complete(ada, project.id);
      expect(await failure(() => propose())).toEqual(
        expect.objectContaining({ code: 'project_done' }),
      );
    });

    it('needs a share for everyone who works in the project, adding up to the total', async () => {
      const [first, second] = thirds();
      const incomplete = await failure(() => propose({ shares: [first!, second!] }));
      expect(incomplete).toBeInstanceOf(Validation);
      expect(incomplete).toMatchObject({
        code: 'cost_invalid',
        fieldErrors: [expect.objectContaining({ path: 'shares', code: 'shares_incomplete' })],
      });
      const short = await failure(() => propose({ totalCents: 30_001 }));
      expect(short).toMatchObject({
        fieldErrors: [expect.objectContaining({ code: 'shares_not_total' })],
      });
      // Joining members aren't part of costs.
      await addMember(memory, project.id, alan.userId, 'joining');
      const joining = await failure(() =>
        propose({ shares: [...thirds(), { userId: alan.userId, amountCents: 0 }] }),
      );
      expect(joining).toMatchObject({
        fieldErrors: [
          expect.objectContaining({ path: 'shares.3.userId', code: 'share_not_member' }),
        ],
      });
      const tooMuch = await failure(() =>
        propose({
          totalCents: DEFAULT_COST_MAX_CENTS + 1,
          shares: [
            { userId: ada.userId, amountCents: DEFAULT_COST_MAX_CENTS + 1 },
            { userId: grace.userId, amountCents: 0 },
            { userId: linus.userId, amountCents: 0 },
          ],
        }),
      );
      expect(tooMuch).toMatchObject({
        fieldErrors: [expect.objectContaining({ path: 'totalCents', code: 'total_invalid' })],
      });
      expect(events('cost.proposed')).toEqual([]);
    });

    it('takes the shares as basis points, and a buyer who works in the project', async () => {
      const cost = await propose({
        buyerId: linus.userId,
        receiptRequired: false,
        shares: [
          { userId: linus.userId, bps: 2_000 },
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 3_000 },
        ],
      });
      expect(cost).toMatchObject({
        buyerId: linus.userId,
        receiptRequired: false,
        shares: [
          { userId: ada.userId, amountCents: 15_000 },
          { userId: grace.userId, amountCents: 9_000 },
          { userId: linus.userId, amountCents: 6_000 },
        ],
      });
      expect(await failure(() => propose({ buyerId: margaret.userId }))).toMatchObject({
        fieldErrors: [expect.objectContaining({ code: 'buyer_not_member' })],
      });
    });

    it('is approved at once by an owner working alone', async () => {
      await memory.members.leave(grace, project.id);
      await memory.members.leave(linus, project.id);
      const own = await memory.tasks.create(ada, project.id, { title: 'Buy a light' });
      const { cost, awaiting } = await memory.costs.propose(ada, project.id, {
        ...proposal({ taskId: own.id }),
        shares: [{ userId: ada.userId, amountCents: 30_000 }],
      });
      expect(cost).toMatchObject({ status: 'approved', decidedBy: ada.userId });
      expect(awaiting).toEqual([]);
      expect(events('cost.approved')).toHaveLength(1);
    });
  });

  describe('counter', () => {
    it('makes the next version, which only its proposer approved', async () => {
      const cost = await propose();
      clock.advance({ seconds: 1 });
      await memory.costs.approve(ada, project.id, cost.id, { version: 1 });
      clock.advance({ hours: 1 });
      const shares = [
        { userId: ada.userId, amountCents: 15_000 },
        { userId: grace.userId, amountCents: 15_000 },
        { userId: linus.userId, amountCents: 0 },
      ];
      const { cost: countered, awaiting } = await memory.costs.counter(linus, project.id, cost.id, {
        basedOnVersion: 1,
        shares,
      });
      expect(countered).toMatchObject({
        shares,
        version: 2,
        versionBy: linus.userId,
        approvals: [{ userId: linus.userId, at: clock.now() }],
        status: 'open',
        // The rest stays as it was: Grace still buys it.
        buyerId: grace.userId,
        totalCents: 30_000,
      });
      expect(awaiting).toEqual([ada.userId, grace.userId]);
      expect(await costNow(cost.id)).toEqual(countered);
      expect(events('cost.countered')).toEqual([
        {
          actorId: linus.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { costId: cost.id, version: 2, basedOnVersion: 1, totalCents: 30_000 },
        },
      ]);
    });

    it('answers only the version read, as someone who works in the project, by hand', async () => {
      const cost = await propose();
      const change = { basedOnVersion: 1, totalCents: 30_000, shares: thirds().reverse() };
      // The same shares, in another order, change nothing.
      expect(
        await failure(() => memory.costs.counter(linus, project.id, cost.id, change)),
      ).toMatchObject({
        code: 'cost_invalid',
        fieldErrors: [expect.objectContaining({ code: 'counter_unchanged' })],
      });
      await memory.costs.counter(linus, project.id, cost.id, {
        basedOnVersion: 1,
        totalCents: 30_000,
        purpose: 'Studio, two days',
      });
      const superseded = await failure(() =>
        memory.costs.counter(ada, project.id, cost.id, { basedOnVersion: 1, purpose: 'Stage' }),
      );
      expect(superseded).toBeInstanceOf(Conflict);
      expect(superseded).toMatchObject({
        code: 'cost_version_superseded',
        details: { version: 2 },
      });
      expect(
        await failure(() =>
          memory.costs.counter(agent(ada), project.id, cost.id, {
            basedOnVersion: 2,
            purpose: 'Stage',
          }),
        ),
      ).toMatchObject({ code: 'agent_not_allowed' });
      await addMember(memory, project.id, alan.userId, 'joining');
      expect(
        await failure(() =>
          memory.costs.counter(alan, project.id, cost.id, { basedOnVersion: 2, purpose: 'Stage' }),
        ),
      ).toMatchObject({ code: 'not_allowed' });
      expect(
        await failure(() =>
          memory.costs.counter(ada, project.id, UNKNOWN, { basedOnVersion: 1, purpose: 'Stage' }),
        ),
      ).toMatchObject({ code: 'cost_not_found' });
    });
  });

  describe('approve', () => {
    it('approves the cost once everyone with a share approved the same version', async () => {
      const cost = await propose();
      clock.advance({ seconds: 1 });
      const byAda = await memory.costs.approve(ada, project.id, cost.id, { version: 1 });
      expect(byAda.cost.status).toBe('open');
      expect(byAda.awaiting).toEqual([linus.userId]);
      clock.advance({ seconds: 1 });
      const byLinus = await memory.costs.approve(linus, project.id, cost.id, { version: 1 });
      expect(byLinus.cost).toMatchObject({
        status: 'approved',
        decidedBy: linus.userId,
        decidedAt: clock.now(),
        approvals: [grace, ada, linus].map(({ userId }): unknown =>
          expect.objectContaining({ userId }),
        ),
      });
      expect(byLinus.awaiting).toEqual([]);
      expect(await costNow(cost.id)).toEqual(byLinus.cost);
      expect(events('cost.member_approved').map(({ payload }) => payload)).toEqual([
        { costId: cost.id, version: 1, userId: ada.userId },
        { costId: cost.id, version: 1, userId: linus.userId },
      ]);
      expect(events('cost.approved')).toEqual([
        {
          actorId: linus.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            costId: cost.id,
            version: 1,
            totalCents: 30_000,
            currency: 'usd',
            buyerId: grace.userId,
          },
        },
      ]);
    });

    it('changes nothing when approving again, before or after everyone did', async () => {
      const cost = await propose();
      const again = await memory.costs.approve(grace, project.id, cost.id, { version: 1 });
      expect(again.cost).toEqual(cost);
      const approved = await approvedCost();
      const after = await memory.costs.approve(ada, project.id, approved.id, { version: 1 });
      expect(after.cost).toEqual(approved);
      expect(events('cost.member_approved')).toHaveLength(2);
      expect(events('cost.approved')).toHaveLength(1);
    });

    it('approves the cost once when two approve at the same moment', async () => {
      const cost = await propose();
      await Promise.all([
        memory.costs.approve(ada, project.id, cost.id, { version: 1 }),
        memory.costs.approve(linus, project.id, cost.id, { version: 1 }),
      ]);
      expect((await costNow(cost.id)).status).toBe('approved');
      expect(events('cost.approved')).toHaveLength(1);
    });

    it('refuses a superseded version, a cost no longer open, and Claude Code', async () => {
      const cost = await propose();
      await memory.costs.counter(linus, project.id, cost.id, {
        basedOnVersion: 1,
        purpose: 'Studio, two days',
      });
      const superseded = await failure(() =>
        memory.costs.approve(ada, project.id, cost.id, { version: 1 }),
      );
      expect(superseded).toBeInstanceOf(Conflict);
      expect(superseded).toMatchObject({ code: 'cost_version_superseded' });
      expect(
        await failure(() => memory.costs.approve(agent(ada), project.id, cost.id, { version: 2 })),
      ).toMatchObject({ code: 'agent_not_allowed' });
      await memory.costs.decline(ada, project.id, cost.id, { version: 2, reason: 'Too much.' });
      const closed = await failure(() =>
        memory.costs.approve(grace, project.id, cost.id, { version: 2 }),
      );
      expect(closed).toBeInstanceOf(InvalidState);
      expect(closed).toMatchObject({ code: 'cost_not_open' });
    });
  });

  describe('decline', () => {
    it('ends the cost with why', async () => {
      const cost = await propose();
      clock.advance({ minutes: 5 });
      const { cost: declined, awaiting } = await memory.costs.decline(ada, project.id, cost.id, {
        version: 1,
        reason: ' We can borrow a studio. ',
      });
      expect(declined).toMatchObject({
        status: 'declined',
        decidedBy: ada.userId,
        decidedAt: clock.now(),
        reason: 'We can borrow a studio.',
      });
      expect(awaiting).toEqual([]);
      expect(await costNow(cost.id)).toEqual(declined);
      expect(events('cost.declined')).toEqual([
        {
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { costId: cost.id, version: 1 },
        },
      ]);
    });

    it("is not for the version's proposer, nor for Claude Code", async () => {
      const cost = await propose();
      const own = await failure(() =>
        memory.costs.decline(grace, project.id, cost.id, { version: 1, reason: 'Never mind.' }),
      );
      expect(own).toBeInstanceOf(Conflict);
      expect(own).toMatchObject({ code: 'own_version' });
      expect(
        await failure(() =>
          memory.costs.decline(agent(linus), project.id, cost.id, { version: 1, reason: 'No.' }),
        ),
      ).toMatchObject({ code: 'agent_not_allowed' });
      expect(
        await failure(() =>
          memory.costs.decline(linus, project.id, cost.id, { version: 1, reason: '' }),
        ),
      ).toMatchObject({ code: 'cost_reason_invalid' });
      expect((await costNow(cost.id)).status).toBe('open');
    });
  });

  describe('cancel', () => {
    it('cancels the cost, as whoever proposed it, or an owner', async () => {
      const first = await propose();
      const { cost: byGrace } = await memory.costs.cancel(grace, project.id, first.id, {
        reason: 'We borrowed one.',
      });
      expect(byGrace).toMatchObject({
        status: 'cancelled',
        decidedBy: grace.userId,
        reason: 'We borrowed one.',
        lapseReason: null,
      });
      const approved = await approvedCost();
      const { cost: byAda } = await memory.costs.cancel(ada, project.id, approved.id, {
        reason: 'The shoot moved outside.',
      });
      expect(byAda).toMatchObject({ status: 'cancelled', decidedBy: ada.userId });
      expect(
        events('cost.cancelled').map(({ actorId, payload }) => ({ actorId, payload })),
      ).toEqual([
        {
          actorId: grace.userId,
          payload: { costId: first.id, version: 1, lapseReason: null, status: 'cancelled' },
        },
        {
          actorId: ada.userId,
          payload: { costId: approved.id, version: 1, lapseReason: null, status: 'cancelled' },
        },
      ]);
    });

    it('is not for other members, Claude Code, or a cost that ended', async () => {
      const cost = await propose();
      const other = await failure(() =>
        memory.costs.cancel(linus, project.id, cost.id, { reason: 'Not needed.' }),
      );
      expect(other).toBeInstanceOf(Forbidden);
      expect(other).toMatchObject({ code: 'not_allowed' });
      expect(
        await failure(() =>
          memory.costs.cancel(agent(grace), project.id, cost.id, { reason: 'Not needed.' }),
        ),
      ).toMatchObject({ code: 'agent_not_allowed' });
      expect(
        await failure(() => memory.costs.cancel(ada, project.id, UNKNOWN, { reason: 'Gone.' })),
      ).toMatchObject({ code: 'cost_not_found' });
      await memory.costs.decline(ada, project.id, cost.id, { version: 1, reason: 'Too much.' });
      const ended = await failure(() =>
        memory.costs.cancel(grace, project.id, cost.id, { reason: 'Not needed.' }),
      );
      expect(ended).toBeInstanceOf(InvalidState);
      expect(ended).toMatchObject({ code: 'cost_ended' });
    });
  });

  describe('reading costs', () => {
    it('lists them newest first, a page at a time, or only those in a status', async () => {
      const first = await propose();
      clock.advance({ minutes: 1 });
      const second = await propose({ purpose: 'Lights' });
      await memory.costs.decline(ada, project.id, first.id, { version: 1, reason: 'No.' });
      const page = await memory.costs.list(ada, project.id, { limit: 1 });
      expect(page.items.map(({ cost }) => cost.id)).toEqual([second.id]);
      expect(page.items[0]!.awaiting).toEqual([ada.userId, linus.userId]);
      const next = await memory.costs.list(ada, project.id, { limit: 1, cursor: page.nextCursor });
      expect(next.items.map(({ cost }) => cost.id)).toEqual([first.id]);
      expect(next.nextCursor).toBeNull();
      const declined = await memory.costs.list(linus, project.id, { status: 'declined' });
      expect(declined.items.map(({ cost }) => cost.id)).toEqual([first.id]);
      expect((await memory.costs.list(linus, project.id)).items).toHaveLength(2);
    });

    it('reads one, still once the project is done, for those who work in it', async () => {
      const cost = await propose();
      expect(await memory.costs.get(linus, project.id, cost.id)).toEqual({
        cost,
        awaiting: [ada.userId, linus.userId],
        contributions: [],
      });
      expect(await failure(() => memory.costs.get(ada, project.id, UNKNOWN))).toMatchObject({
        code: 'cost_not_found',
      });
      // Their Claude Code reads it too (#45).
      expect(await memory.costs.get(agent(ada), project.id, cost.id)).toEqual({
        cost,
        awaiting: [ada.userId, linus.userId],
        contributions: [],
      });
      await addMember(memory, project.id, alan.userId, 'joining');
      expect(await failure(() => memory.costs.get(alan, project.id, cost.id))).toMatchObject({
        code: 'not_allowed',
      });
      expect(await failure(() => memory.costs.list(margaret, project.id))).toMatchObject({
        code: 'project_not_found',
      });
      await memory.lifecycle.complete(ada, project.id);
      expect((await memory.costs.get(grace, project.id, cost.id)).cost.status).toBe('cancelled');
    });
  });

  describe('when the team or the project changes', () => {
    it('cancels every cost not yet released when someone joining becomes a member', async () => {
      const approved = await approvedCost();
      const open = await propose({ purpose: 'Lights' });
      const declined = await propose({ purpose: 'Snacks' });
      await memory.costs.decline(ada, project.id, declined.id, { version: 1, reason: 'No.' });
      await addMember(memory, project.id, alan.userId, 'joining');
      clock.advance({ days: 1 });
      await agree([grace, linus, alan]);
      for (const { id } of [approved, open]) {
        expect(await costNow(id)).toMatchObject({
          status: 'cancelled',
          decidedBy: null,
          decidedAt: clock.now(),
          reason: null,
          lapseReason: 'member_joined',
        });
      }
      expect((await costNow(declined.id)).status).toBe('declined');
      expect(events('cost.cancelled').map(({ payload }) => payload)).toEqual([
        { costId: approved.id, version: 1, lapseReason: 'member_joined', status: 'cancelled' },
        { costId: open.id, version: 1, lapseReason: 'member_joined', status: 'cancelled' },
      ]);
    });

    it('cancels them when someone who works in the project leaves, not someone joining', async () => {
      const cost = await propose();
      await addMember(memory, project.id, alan.userId, 'joining');
      await memory.members.leave(alan, project.id);
      expect((await costNow(cost.id)).status).toBe('open');
      await memory.members.leave(linus, project.id);
      expect(await costNow(cost.id)).toMatchObject({
        status: 'cancelled',
        lapseReason: 'member_left',
      });
    });

    it('cancels the open ones when the project is completed, and keeps the approved', async () => {
      const approved = await approvedCost();
      const open = await propose({ purpose: 'Lights' });
      await memory.lifecycle.complete(ada, project.id);
      expect(await costNow(open.id)).toMatchObject({
        status: 'cancelled',
        lapseReason: 'project_completed',
      });
      expect((await costNow(approved.id)).status).toBe('approved');
    });

    it('leaves a cost without its task once the task is deleted', async () => {
      const cost = await propose();
      await memory.tasks.delete(grace, project.id, task.id);
      expect(await costNow(cost.id)).toEqual({ ...cost, taskId: null });
    });
  });
});
