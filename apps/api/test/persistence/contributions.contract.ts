import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Contribution, ContributionStatus } from '../../src/domain/contributions.js';
import type { Cost } from '../../src/domain/costs.js';
import type {
  ContributionQuery,
  ContributionRepository,
} from '../../src/repositories/contributions.js';
import type { CostRepository } from '../../src/repositories/costs.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface ContributionHarness {
  readonly contributions: ContributionRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the costs and projects contributions are for, and the people who owe them. */
  readonly costs: CostRepository;
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of contributions to costs (#43) passes, each test on an empty one. */
export function contributionContract(
  name: string,
  create: () => Promise<ContributionHarness>,
): void {
  describe(`contribution repository contract (${name})`, () => {
    let harness: ContributionHarness;
    let ada: string;
    let grace: string;
    let linus: string;
    let projectId: string;
    const at = new Date('2027-02-01T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x800;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function person(displayName: string): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName,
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

    /** Grace's studio, $300, approved and collecting: she buys it, Ada and Linus pay $100 each. */
    async function cost(minute = 0): Promise<Cost> {
      const collecting: Cost = {
        id: nextId(),
        projectId,
        taskId: null,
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
        approvals: [ada, grace, linus].map((userId) => ({ userId, at: minutes(minute) })),
        status: 'funding',
        decidedBy: linus,
        decidedAt: minutes(minute),
        reason: null,
        lapseReason: null,
        fundedAt: null,
        releaseHeldAt: null,
        releasedAt: null,
        receipt: null,
        receiptRemindedAt: null,
        refundedAt: null,
        createdAt: minutes(minute),
        updatedAt: minutes(minute),
      };
      await run(() => harness.costs.insert(collecting));
      return collecting;
    }

    function asked(
      of: Pick<Cost, 'id'>,
      userId: string,
      overrides: Partial<Contribution> & { minute?: number } = {},
    ): Contribution {
      const { minute = 0, ...rest } = overrides;
      return {
        id: nextId(),
        costId: of.id,
        projectId,
        userId,
        amountCents: 10_000,
        currency: 'usd',
        status: 'requested',
        checkoutSessionId: null,
        checkoutExpiresAt: null,
        payAttempts: 0,
        paymentIntentId: null,
        chargeId: null,
        feeCents: null,
        paidAt: null,
        remindedOn: null,
        cancelledAt: null,
        transferId: null,
        releasedAt: null,
        refundId: null,
        refundedAt: null,
        createdAt: minutes(minute),
        updatedAt: minutes(minute),
        ...rest,
      };
    }

    function query(overrides: Partial<ContributionQuery> = {}): ContributionQuery {
      return { status: null, before: null, limit: 10, ...overrides };
    }

    beforeEach(async () => {
      harness = await create();
      [ada, grace, linus] = [await person('Ada'), await person('Grace'), await person('Linus')];
      projectId = await project();
    });

    it('keeps a contribution, and each change to it, only in a unit of work', async () => {
      const studio = await cost();
      const share = asked(studio, ada);
      await expect(harness.contributions.insert(share)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await run(() => harness.contributions.insert(share));
      expect(await harness.contributions.get(share.id)).toEqual(share);
      expect(await harness.contributions.get(nextId())).toBeNull();

      const opened: Contribution = {
        ...share,
        payAttempts: 1,
        checkoutSessionId: 'cs_test_1',
        checkoutExpiresAt: minutes(24 * 60),
        remindedOn: '2027-02-02',
        updatedAt: minutes(1),
      };
      await expect(harness.contributions.update(opened)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await run(() => harness.contributions.update(opened));
      const paid: Contribution = {
        ...opened,
        status: 'paid',
        paymentIntentId: 'pi_test_1',
        paidAt: minutes(2),
        chargeId: 'ch_test_1',
        feeCents: 320,
        updatedAt: minutes(3),
      };
      await run(() => harness.contributions.update(paid));
      expect(await run(() => harness.contributions.get(share.id, { forUpdate: true }))).toEqual(
        paid,
      );
      await expect(run(() => harness.contributions.update(asked(studio, linus)))).rejects.toThrow(
        /is not stored/,
      );
    });

    it('asks each member once per cost', async () => {
      const studio = await cost();
      await run(() => harness.contributions.insert(asked(studio, ada)));
      await expect(run(() => harness.contributions.insert(asked(studio, ada)))).rejects.toThrow();
      const lights = await cost(1);
      await run(() => harness.contributions.insert(asked(lights, ada)));
    });

    it("lists a cost's contributions in the order Troupe asked for them, locked if asked", async () => {
      const studio = await cost();
      const first = asked(studio, ada);
      const second = asked(studio, linus);
      await run(async () => {
        await harness.contributions.insert(second);
        await harness.contributions.insert(first);
      });
      expect(await harness.contributions.ofCost(studio.id)).toEqual([first, second]);
      expect(await run(() => harness.contributions.ofCost(studio.id, { forUpdate: true }))).toEqual(
        [first, second],
      );
      expect(await harness.contributions.ofCost(nextId())).toEqual([]);
    });

    it("lists a member's own, newest first, by status, a page at a time", async () => {
      const costs = [await cost(), await cost(1), await cost(2)];
      const statuses: ContributionStatus[] = ['paid', 'requested', 'cancelled'];
      const mine = costs.map((of, index) => {
        const status = statuses[index]!;
        return asked(of, ada, {
          minute: index,
          status,
          ...(status === 'paid' ? { paymentIntentId: `pi_test_${String(index)}`, paidAt: at } : {}),
          ...(status === 'cancelled' ? { cancelledAt: minutes(index) } : {}),
        });
      });
      await run(async () => {
        for (const contribution of mine) await harness.contributions.insert(contribution);
        await harness.contributions.insert(asked(costs[0]!, linus));
      });

      const ids = (rows: readonly Contribution[]) => rows.map(({ id: shareId }) => shareId);
      expect(ids(await harness.contributions.ofUser(ada, query()))).toEqual(
        ids([...mine].reverse()),
      );
      expect(ids(await harness.contributions.ofUser(ada, query({ status: 'paid' })))).toEqual([
        mine[0]!.id,
      ]);
      // One more than asked for, to tell whether more follow.
      expect(ids(await harness.contributions.ofUser(ada, query({ limit: 1 })))).toEqual([
        mine[2]!.id,
        mine[1]!.id,
      ]);
      const after = { createdAt: mine[1]!.createdAt, id: mine[1]!.id };
      expect(ids(await harness.contributions.ofUser(ada, query({ before: after })))).toEqual([
        mine[0]!.id,
      ]);
      expect(await harness.contributions.ofUser(grace, query())).toEqual([]);
    });

    it('lists those still asked for across projects, oldest first, up to a limit', async () => {
      const studio = await cost();
      const lights = await cost(1);
      const oldest = asked(studio, ada);
      const newer = asked(lights, linus, { minute: 1 });
      await run(async () => {
        await harness.contributions.insert(newer);
        await harness.contributions.insert(oldest);
        await harness.contributions.insert(
          asked(studio, linus, { status: 'paid', paymentIntentId: 'pi_test_9', paidAt: at }),
        );
      });
      expect(await harness.contributions.requested(10)).toEqual([oldest, newer]);
      expect(await harness.contributions.requested(1)).toEqual([oldest]);
    });

    /** A share of `of` paid `minute` minutes in, with its charge settled. */
    function settled(
      of: Pick<Cost, 'id'>,
      userId: string,
      n: number,
      overrides: Partial<Contribution> & { minute?: number } = {},
    ): Contribution {
      return asked(of, userId, {
        status: 'paid',
        paymentIntentId: `pi_test_${String(n)}`,
        paidAt: minutes(overrides.minute ?? 0),
        chargeId: `ch_test_${String(n)}`,
        feeCents: 320,
        ...overrides,
      });
    }

    /** The cost funded, then released to its buyer; or completed, with its receipt. */
    async function release(of: Cost, completed = false): Promise<void> {
      const released: Cost = {
        ...of,
        status: 'released',
        fundedAt: minutes(40),
        releasedAt: minutes(41),
        updatedAt: minutes(41),
      };
      const receipt = { assetId: null, spentCents: 0, note: null, at: minutes(42) };
      await run(() =>
        harness.costs.update(
          completed
            ? { ...released, status: 'completed', receipt, updatedAt: minutes(42) }
            : released,
        ),
      );
    }

    it("keeps where a share's money went: to the buyer, or back to its member (#44)", async () => {
      const studio = await cost();
      const [toBuyer, back] = [settled(studio, ada, 1), settled(studio, linus, 2)];
      await run(async () => {
        await harness.contributions.insert(toBuyer);
        await harness.contributions.insert(back);
      });
      const released: Contribution = {
        ...toBuyer,
        transferId: 'tr_test_1',
        releasedAt: minutes(5),
        updatedAt: minutes(5),
      };
      const refunded: Contribution = {
        ...back,
        status: 'refunded',
        refundId: 're_test_2',
        refundedAt: minutes(6),
        updatedAt: minutes(6),
      };
      await run(async () => {
        await harness.contributions.update(released);
        await harness.contributions.update(refunded);
      });
      expect(await harness.contributions.get(toBuyer.id)).toEqual(released);
      expect(await harness.contributions.get(back.id)).toEqual(refunded);
    });

    it('lists the paid shares of released costs not yet sent to the buyer, oldest first (#44)', async () => {
      const studio = await cost();
      const lights = await cost(1);
      const camera = await cost(2);
      await release(studio);
      await release(lights, true);
      const waiting = settled(studio, ada, 1, { minute: 3 });
      const first = settled(lights, linus, 2, { minute: 1 });
      await run(async () => {
        for (const share of [
          waiting,
          first,
          settled(studio, grace, 3, { transferId: 'tr_test_3', releasedAt: minutes(50) }),
          settled(camera, ada, 4),
          asked(studio, linus),
        ]) {
          await harness.contributions.insert(share);
        }
      });
      expect(await harness.contributions.awaitingRelease(10)).toEqual([first, waiting]);
      expect(await harness.contributions.awaitingRelease(1)).toEqual([first]);
    });
  });
}
