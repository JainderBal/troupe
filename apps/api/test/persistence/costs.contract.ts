import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Cost, CostStatus } from '../../src/domain/costs.js';
import type { Task } from '../../src/domain/tasks.js';
import type { CostQuery, CostRepository } from '../../src/repositories/costs.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface CostHarness {
  readonly costs: CostRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects and tasks costs are for, and the people who share them. */
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of shared costs (#42) passes, each test on an empty one. */
export function costContract(name: string, create: () => Promise<CostHarness>): void {
  describe(`cost repository contract (${name})`, () => {
    let harness: CostHarness;
    let ada: string;
    let grace: string;
    let linus: string;
    let projectId: string;
    let taskId: string;
    const at = new Date('2027-02-01T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x400;
    let taskNumbers = 0;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function person(name: string): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName: name,
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    async function project(): Promise<string> {
      const created = nextId();
      await run(() =>
        harness.projects.insert({
          id: created,
          title: 'Night Market',
          description: 'A short film.',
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
        }),
      );
      return created;
    }

    async function task(inProject: string): Promise<string> {
      const created: Task = {
        id: nextId(),
        projectId: inProject,
        number: (taskNumbers += 1),
        title: 'Book the studio',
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
        createdBy: grace,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await run(() => harness.tasks.insert(created));
      return created.id;
    }

    /** Grace's cost for the studio, open, at `createdAt` minutes in: a third each of $300. */
    function proposed(overrides: Partial<Cost> & { minute?: number } = {}): Cost {
      const { minute = 0, ...rest } = overrides;
      return {
        id: nextId(),
        projectId,
        taskId,
        proposedBy: grace,
        purpose: 'Studio rental',
        totalCents: 30_000,
        currency: 'usd',
        deadline: minutes(14 * 24 * 60),
        buyerId: grace,
        receiptRequired: true,
        shares: [ada, grace, linus].map((userId) => ({ userId, amountCents: 10_000 })),
        version: 1,
        versionBy: grace,
        approvals: [{ userId: grace, at: minutes(minute) }],
        status: 'open',
        decidedBy: null,
        decidedAt: null,
        reason: null,
        lapseReason: null,
        fundedAt: null,
        createdAt: minutes(minute),
        updatedAt: minutes(minute),
        ...rest,
      };
    }

    function inStatus(cost: Cost, status: CostStatus): Cost {
      const ended = status === 'open' ? {} : { decidedBy: ada, decidedAt: minutes(30) };
      const reason = status === 'declined' || status === 'cancelled' ? { reason: 'No.' } : {};
      return { ...cost, status, ...ended, ...reason, updatedAt: minutes(30) };
    }

    beforeEach(async () => {
      harness = await create();
      [ada, grace, linus] = [await person('Ada'), await person('Grace'), await person('Linus')];
      projectId = await project();
      taskId = await task(projectId);
    });

    it('keeps a cost with its shares in order and its approvals', async () => {
      const cost = proposed({
        shares: [
          { userId: linus, amountCents: 30_000 },
          { userId: ada, amountCents: 0 },
          { userId: grace, amountCents: 0 },
        ],
      });
      await run(() => harness.costs.insert(cost));
      expect(await harness.costs.get(projectId, cost.id)).toEqual(cost);
      expect(await run(() => harness.costs.get(projectId, cost.id, { forUpdate: true }))).toEqual(
        cost,
      );
      expect(await harness.costs.get(await project(), cost.id)).toBeNull();
      expect(await harness.costs.get(projectId, nextId())).toBeNull();
    });

    it('writes only in a unit of work', async () => {
      const cost = proposed();
      await expect(harness.costs.insert(cost)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await run(() => harness.costs.insert(cost));
      await expect(harness.costs.update(inStatus(cost, 'declined'))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await expect(run(() => harness.costs.update(proposed()))).rejects.toThrow('is not stored');
    });

    it("adds a version's approvals and never takes one back", async () => {
      const cost = proposed();
      await run(() => harness.costs.insert(cost));
      const byAda = {
        ...cost,
        approvals: [...cost.approvals, { userId: ada, at: minutes(1) }],
        updatedAt: minutes(1),
      };
      await run(() => harness.costs.update(byAda));
      // Saved from a copy read before Ada approved: her approval stays.
      await run(() =>
        harness.costs.update({
          ...cost,
          approvals: [...cost.approvals, { userId: linus, at: minutes(2) }],
          updatedAt: minutes(2),
        }),
      );
      expect((await harness.costs.get(projectId, cost.id))?.approvals).toEqual([
        { userId: grace, at: minutes(0) },
        { userId: ada, at: minutes(1) },
        { userId: linus, at: minutes(2) },
      ]);
    });

    it("saves a counter-offer's terms and shares, with only its own version's approvals", async () => {
      const cost = proposed();
      await run(() => harness.costs.insert(cost));
      await run(() =>
        harness.costs.update({
          ...cost,
          approvals: [...cost.approvals, { userId: ada, at: minutes(1) }],
        }),
      );
      const countered: Cost = {
        ...cost,
        purpose: 'Studio for two days',
        totalCents: 60_000,
        buyerId: linus,
        receiptRequired: false,
        shares: [
          { userId: ada, amountCents: 30_000 },
          { userId: grace, amountCents: 30_000 },
          { userId: linus, amountCents: 0 },
        ],
        version: 2,
        versionBy: linus,
        approvals: [{ userId: linus, at: minutes(5) }],
        updatedAt: minutes(5),
      };
      await run(() => harness.costs.update(countered));
      expect(await harness.costs.get(projectId, cost.id)).toEqual(countered);
      const approved: Cost = {
        ...countered,
        approvals: [
          ...countered.approvals,
          { userId: ada, at: minutes(6) },
          { userId: grace, at: minutes(7) },
        ],
        status: 'approved',
        decidedBy: grace,
        decidedAt: minutes(7),
        updatedAt: minutes(7),
      };
      await run(() => harness.costs.update(approved));
      expect(await harness.costs.get(projectId, cost.id)).toEqual(approved);
      const lapsed: Cost = {
        ...approved,
        status: 'cancelled',
        decidedBy: null,
        decidedAt: minutes(9),
        lapseReason: 'member_joined',
        updatedAt: minutes(9),
      };
      await run(() => harness.costs.update(lapsed));
      expect(await harness.costs.get(projectId, cost.id)).toEqual(lapsed);
    });

    it('lists costs newest first, a page at a time, or only those in a status', async () => {
      const [first, second, third] = [
        proposed({ minute: 1 }),
        inStatus(proposed({ minute: 2 }), 'declined'),
        proposed({ minute: 3 }),
      ];
      const elsewhere = { ...proposed({ minute: 4 }), projectId: await project(), taskId: null };
      await run(async () => {
        for (const cost of [first, second, third, elsewhere]) await harness.costs.insert(cost);
      });
      const all: CostQuery = { status: null, before: null, limit: 10 };
      const ids = async (query: Partial<CostQuery>) =>
        (await harness.costs.list(projectId, { ...all, ...query })).map((cost) => cost.id);
      expect(await ids({})).toEqual([third.id, second.id, first.id]);
      // Up to one more than the page, to tell whether another follows.
      expect(await ids({ limit: 1 })).toEqual([third.id, second.id]);
      expect(await ids({ before: { createdAt: third.createdAt, id: third.id } })).toEqual([
        second.id,
        first.id,
      ]);
      expect(await ids({ status: 'open' })).toEqual([third.id, first.id]);
      expect(await ids({ status: 'declined' })).toEqual([second.id]);
      expect((await harness.costs.list(projectId, all))[1]).toEqual(second);
      // At the same moment, by id.
      const tie = proposed({ minute: 3 });
      await run(() => harness.costs.insert(tie));
      expect(await ids({ limit: 2 })).toEqual([tie.id, third.id, second.id]);
      expect(await ids({ before: { createdAt: tie.createdAt, id: tie.id } })).toEqual([
        third.id,
        second.id,
        first.id,
      ]);
    });

    it('lists the costs not yet released, oldest first', async () => {
      const costs = [
        inStatus(proposed({ minute: 4 }), 'approved'),
        proposed({ minute: 1 }),
        inStatus(proposed({ minute: 2 }), 'declined'),
        inStatus(proposed({ minute: 3 }), 'cancelled'),
        { ...proposed({ minute: 5 }), projectId: await project(), taskId: null },
      ];
      await run(async () => {
        for (const cost of costs) await harness.costs.insert(cost);
      });
      const unreleased = await run(() => harness.costs.unreleased(projectId, { forUpdate: true }));
      expect(unreleased).toEqual([costs[1], costs[0]]);
      expect(await harness.costs.unreleased(projectId)).toEqual([costs[1], costs[0]]);
    });

    it('lists the costs in a status across projects, oldest first, up to a limit (#43)', async () => {
      const costs = [
        inStatus(proposed({ minute: 2 }), 'approved'),
        inStatus(
          { ...proposed({ minute: 1 }), projectId: await project(), taskId: null },
          'approved',
        ),
        proposed({ minute: 0 }),
        inStatus(proposed({ minute: 3 }), 'approved'),
      ];
      await run(async () => {
        for (const cost of costs) await harness.costs.insert(cost);
      });
      expect(await harness.costs.withStatus('approved', 10)).toEqual([
        costs[1],
        costs[0],
        costs[3],
      ]);
      expect(await harness.costs.withStatus('approved', 2)).toEqual([costs[1], costs[0]]);
      expect(await harness.costs.withStatus('funded', 10)).toEqual([]);
    });

    it('keeps a cost once its task is deleted, without the task', async () => {
      const cost = proposed();
      await run(() => harness.costs.insert(cost));
      await run(() => harness.tasks.delete(projectId, taskId));
      expect(await harness.costs.get(projectId, cost.id)).toEqual({ ...cost, taskId: null });
    });
  });
}
