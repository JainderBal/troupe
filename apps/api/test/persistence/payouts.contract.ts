import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Income } from '../../src/domain/ledger.js';
import type {
  Payout,
  PayoutUnwind,
  Statement,
  Transfer,
  TransferReversal,
} from '../../src/domain/payouts.js';
import type { IncomeRepository } from '../../src/repositories/ledger.js';
import type {
  PayoutPageQuery,
  PayoutRepository,
  PayoutUnwindRepository,
  TransferRepository,
} from '../../src/repositories/payouts.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface PayoutHarness {
  readonly payouts: PayoutRepository;
  readonly transfers: TransferRepository;
  readonly unwinds: PayoutUnwindRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects, people, memberships and income payouts point at. */
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
  readonly income: IncomeRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

function ids(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

/** The contract every store of payouts, transfers and unwinds (#40) passes, each on an empty one. */
export function payoutContract(name: string, create: () => Promise<PayoutHarness>): void {
  describe(`payout repository contract (${name})`, () => {
    let harness: PayoutHarness;
    let ada: string;
    let grace: string;
    let projectId: string;
    /** Ada's and Grace's memberships of the project. */
    let members: Record<string, string>;
    let incomeId: string;
    const at = new Date('2027-03-01T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x900;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);
    const page = (overrides: Partial<PayoutPageQuery> = {}): PayoutPageQuery => ({
      before: null,
      limit: 10,
      ...overrides,
    });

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

    /** A done project of Ada's, with Grace in it, and its members' memberships. */
    async function project(): Promise<{ projectId: string; members: Record<string, string> }> {
      const created = nextId();
      const joined: Record<string, string> = {};
      await run(async () => {
        await harness.projects.insert({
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
          status: 'done',
          activatedAt: at,
          completedAt: at,
          cancelledAt: null,
          createdBy: ada,
          createdAt: at,
          updatedAt: at,
          version: 1,
        });
        for (const [userId, role] of [
          [ada, 'owner'],
          [grace, 'member'],
        ] as const) {
          joined[userId] = nextId();
          await harness.memberships.insert({
            id: joined[userId],
            projectId: created,
            userId,
            role,
            roleId: null,
            refCode: `P${joined[userId].slice(-7).toUpperCase()}`,
            showOnPage: false,
            joinedAt: at,
            leftAt: null,
          });
        }
      });
      return { projectId: created, members: joined };
    }

    /** A sale of the film, $103 of which Stripe kept $3. */
    async function sale(): Promise<string> {
      const n = String(sequence);
      const line: Income = {
        id: nextId(),
        projectId,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: null,
        paymentIntentId: `pi_test_${n}`,
        chargeId: `ch_test_${n}`,
        amountCents: 10_300,
        currency: 'usd',
        settlement: {
          balanceTransactionId: `txn_test_${n}`,
          grossCents: 10_300,
          feeCents: 300,
          netCents: 10_000,
          currency: 'usd',
        },
        refundedCents: 0,
        disputeStatus: null,
        status: 'recorded',
        agreementVersion: 1,
        payerEmail: null,
        payerCountry: null,
        paidAt: at,
        recordedAt: at,
        updatedAt: at,
      };
      await run(() => harness.income.insert(line));
      return line.id;
    }

    function statement(heldCents = 10_000, currency: Payout['currency'] = 'usd'): Statement {
      const half = heldCents / 2;
      return {
        currency,
        heldCents,
        income: [{ incomeId, agreementVersion: 1, cents: heldCents }],
        lines: [ada, grace].map((userId) => ({
          kind: 'share' as const,
          userId,
          agreementVersion: 1,
          cents: half,
        })),
        payees: [ada, grace].map((userId) => ({
          userId,
          grossCents: half,
          recoveredCents: 0,
          transferCents: half,
          costRepaidCents: 0,
        })),
      };
    }

    /** Payout `number` of the project, proposed by Troupe `minute` minutes in. */
    function proposed(number: number, overrides: Partial<Payout> & { minute?: number } = {}) {
      const { minute = 0, ...rest } = overrides;
      const currency = rest.currency ?? 'usd';
      const payout: Payout = {
        id: nextId(),
        projectId,
        number,
        currency,
        status: 'proposed',
        statementVersion: 1,
        statement: statement(10_000, currency),
        proposedBy: null,
        approvals: [],
        declinedBy: null,
        comment: null,
        approvedAt: null,
        declinedAt: null,
        paidAt: null,
        createdAt: minutes(minute),
        updatedAt: minutes(minute),
        ...rest,
      };
      return payout;
    }

    /** Payout `number`, everyone approved it, and Troupe paid it out. */
    function paid(number: number, overrides: Partial<Payout> & { minute?: number } = {}) {
      const minute = overrides.minute ?? 0;
      return proposed(number, {
        status: 'paid',
        approvals: [
          { userId: ada, at: minutes(minute) },
          { userId: grace, at: minutes(minute + 1) },
        ],
        approvedAt: minutes(minute + 1),
        paidAt: minutes(minute + 2),
        updatedAt: minutes(minute + 2),
        ...overrides,
      });
    }

    function transfer(
      payout: Pick<Payout, 'id'>,
      userId: string,
      overrides: Partial<Transfer> & { minute?: number } = {},
    ): Transfer {
      const { minute = 0, ...rest } = overrides;
      return {
        id: nextId(),
        payoutId: payout.id,
        projectId,
        userId,
        membershipId: members[userId]!,
        amountCents: 5_000,
        costRepaidCents: 0,
        currency: 'usd',
        status: 'pending',
        stripeTransferId: null,
        reversedCents: 0,
        lastError: null,
        sendingAt: null,
        heldRemindedAt: null,
        sentAt: null,
        createdAt: minutes(minute),
        updatedAt: minutes(minute),
        ...rest,
      };
    }

    function sent(
      payout: Pick<Payout, 'id'>,
      userId: string,
      n: number,
      overrides: Partial<Transfer> & { minute?: number } = {},
    ): Transfer {
      return transfer(payout, userId, {
        status: 'sent',
        stripeTransferId: `tr_test_${String(n)}`,
        sentAt: minutes(overrides.minute ?? 0),
        ...overrides,
      });
    }

    function unwind(payout: Pick<Payout, 'id'>, minute = 0): PayoutUnwind {
      return {
        id: nextId(),
        payoutId: payout.id,
        projectId,
        incomeId,
        currency: 'usd',
        cents: 5_000,
        lines: [
          { index: 0, cents: 2_500 },
          { index: 1, cents: 2_500 },
        ],
        createdAt: minutes(minute),
      };
    }

    function reversal(
      of: PayoutUnwind,
      taken: Transfer | null,
      userId: string,
      overrides: Partial<TransferReversal> = {},
    ): TransferReversal {
      return {
        id: nextId(),
        unwindId: of.id,
        payoutId: of.payoutId,
        projectId,
        userId,
        transferId: taken?.id ?? null,
        currency: 'usd',
        cents: 2_500,
        reversedCents: 0,
        carriedCents: 0,
        stripeReversalId: null,
        status: 'pending',
        createdAt: of.createdAt,
        updatedAt: of.createdAt,
        ...overrides,
      };
    }

    beforeEach(async () => {
      harness = await create();
      [ada, grace] = [await person('Ada'), await person('Grace')];
      ({ projectId, members } = await project());
      incomeId = await sale();
    });

    describe('payouts', () => {
      it('keeps a payout, and each change to it, only in a unit of work', async () => {
        const first = proposed(1);
        await expect(harness.payouts.insert(first)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
        await run(() => harness.payouts.insert(first));
        expect(await harness.payouts.get(projectId, first.id)).toEqual(first);
        expect(await harness.payouts.get(nextId(), first.id)).toBeNull();
        expect(await harness.payouts.get(projectId, nextId())).toBeNull();

        const approved: Payout = {
          ...first,
          approvals: [{ userId: grace, at: minutes(1) }],
          updatedAt: minutes(1),
        };
        await expect(harness.payouts.update(approved)).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
        await run(() => harness.payouts.update(approved));
        expect(
          await run(() => harness.payouts.get(projectId, first.id, { forUpdate: true })),
        ).toEqual(approved);
        await expect(run(() => harness.payouts.update(proposed(2)))).rejects.toThrow(
          /is not stored/,
        );
      });

      it("keeps only the current version's approvals on a payout, the earlier ones apart", async () => {
        const first = proposed(1, { approvals: [{ userId: ada, at: minutes(1) }] });
        await run(() => harness.payouts.insert(first));
        const restated: Payout = {
          ...first,
          statementVersion: 2,
          statement: statement(20_000),
          approvals: [],
          updatedAt: minutes(2),
        };
        await run(() => harness.payouts.update(restated));
        expect(await harness.payouts.get(projectId, first.id)).toEqual(restated);

        const both: Payout = {
          ...restated,
          approvals: [
            { userId: grace, at: minutes(3) },
            { userId: ada, at: minutes(4) },
          ],
          updatedAt: minutes(4),
        };
        await run(() => harness.payouts.update({ ...both, approvals: both.approvals.slice(0, 1) }));
        await run(() => harness.payouts.update(both));
        expect(await harness.payouts.get(projectId, first.id)).toEqual(both);
      });

      it('numbers payouts within a project, with one waiting for approval per currency', async () => {
        const first = proposed(1);
        await run(() => harness.payouts.insert(first));
        const again = proposed(1, {
          status: 'declined',
          declinedBy: grace,
          comment: 'Twice.',
          declinedAt: minutes(1),
          updatedAt: minutes(1),
        });
        await expect(run(() => harness.payouts.insert(again))).rejects.toThrow();
        await expect(run(() => harness.payouts.insert(proposed(2)))).rejects.toThrow();

        const inDollars = proposed(2, { currency: 'cad' });
        await run(() => harness.payouts.insert(inDollars));
        const declined: Payout = {
          ...first,
          status: 'declined',
          declinedBy: grace,
          comment: 'Not yet.',
          declinedAt: minutes(1),
          updatedAt: minutes(1),
        };
        await run(() => harness.payouts.update(declined));
        const third = proposed(3, { minute: 2 });
        await run(() => harness.payouts.insert(third));

        expect(await harness.payouts.count(projectId)).toBe(3);
        expect(await harness.payouts.count(nextId())).toBe(0);
        expect(await harness.payouts.open(projectId, 'usd')).toEqual(third);
        expect(
          await run(() => harness.payouts.open(projectId, 'cad', { forUpdate: true })),
        ).toEqual(inDollars);
        expect(await harness.payouts.open(projectId, 'eur')).toBeNull();
      });

      it('counts the payouts waiting for approval, since the oldest was proposed (#59)', async () => {
        expect(await harness.payouts.awaitingApproval()).toEqual({ count: 0, oldestAt: null });
        const waiting = [proposed(2, { minute: 5 }), proposed(3, { currency: 'cad', minute: 3 })];
        await run(async () => {
          for (const payout of [paid(1), ...waiting]) await harness.payouts.insert(payout);
        });

        expect(await harness.payouts.awaitingApproval()).toEqual({
          count: 2,
          oldestAt: minutes(3),
        });
      });

      it("lists a project's payouts newest first, a page at a time", async () => {
        const payouts = [paid(1), paid(2, { minute: 10 }), proposed(3, { minute: 20 })];
        await run(async () => {
          for (const payout of [...payouts].reverse()) await harness.payouts.insert(payout);
        });

        expect(ids(await harness.payouts.list(projectId, page()))).toEqual(
          ids([...payouts].reverse()),
        );
        // One more than asked for, to tell whether more follow.
        expect(ids(await harness.payouts.list(projectId, page({ limit: 1 })))).toEqual(
          ids([payouts[2]!, payouts[1]!]),
        );
        const after = { createdAt: payouts[1]!.createdAt, id: payouts[1]!.id };
        expect(await harness.payouts.list(projectId, page({ before: after }))).toEqual([
          payouts[0],
        ]);
        expect(await harness.payouts.list(nextId(), page())).toEqual([]);
      });

      it('lists those whose statements paid money out by number, and any by status', async () => {
        const [second, first] = [
          proposed(2, {
            minute: 10,
            status: 'paying',
            approvals: [{ userId: ada, at: minutes(10) }],
            approvedAt: minutes(10),
          }),
          paid(1),
        ];
        const declined = proposed(3, {
          minute: 20,
          status: 'declined',
          declinedBy: ada,
          comment: 'Wrong split.',
          declinedAt: minutes(20),
        });
        const inDollars = paid(4, { minute: 30, currency: 'cad' });
        const open = proposed(5, { minute: 40 });
        await run(async () => {
          for (const payout of [open, inDollars, declined, second, first]) {
            await harness.payouts.insert(payout);
          }
        });

        expect(await harness.payouts.paidOut(projectId, 'usd')).toEqual([first, second]);
        expect(await harness.payouts.paidOut(projectId, 'cad')).toEqual([inDollars]);
        expect(await harness.payouts.paidOut(projectId, 'eur')).toEqual([]);
        expect(ids(await harness.payouts.withStatus(['paying', 'proposed'], 10))).toEqual(
          ids([second, open]),
        );
        expect(ids(await harness.payouts.withStatus(['paid', 'paying'], 2))).toEqual(
          ids([first, second]),
        );
        expect(await harness.payouts.withStatus([], 10)).toEqual([]);
      });
    });

    describe('transfers', () => {
      it("keeps a payout's transfers, one per member, only in a unit of work", async () => {
        const payout = paid(1);
        await run(() => harness.payouts.insert(payout));
        const [toAda, toGrace] = [transfer(payout, ada), transfer(payout, grace)];
        await expect(harness.transfers.insert([toAda])).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
        await expect(harness.transfers.insert([])).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
        await run(() => harness.transfers.insert([toGrace, toAda]));
        await expect(
          run(() => harness.transfers.insert([transfer(payout, ada)])),
        ).rejects.toThrow();

        expect(await harness.transfers.get(toAda.id)).toEqual(toAda);
        expect(await harness.transfers.get(nextId())).toBeNull();
        expect(await harness.transfers.ofPayout(payout.id)).toEqual([toGrace, toAda].sort(byId));
        expect(
          await run(() => harness.transfers.ofPayout(payout.id, { forUpdate: true })),
        ).toHaveLength(2);
        expect(await harness.transfers.ofPayout(nextId())).toEqual([]);

        const claimed: Transfer = { ...toAda, sendingAt: minutes(1), updatedAt: minutes(1) };
        await expect(harness.transfers.update(claimed)).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
        await run(() => harness.transfers.update(claimed));
        const done: Transfer = {
          ...claimed,
          status: 'partially_reversed',
          stripeTransferId: 'tr_test_1',
          sendingAt: null,
          reversedCents: 1_000,
          sentAt: minutes(2),
          updatedAt: minutes(3),
        };
        await run(() => harness.transfers.update(done));
        expect(await run(() => harness.transfers.get(toAda.id, { forUpdate: true }))).toEqual(done);
        expect(await harness.transfers.byStripeId('tr_test_1')).toEqual(done);
        expect(await harness.transfers.byStripeId('tr_test_2')).toBeNull();
        await expect(run(() => harness.transfers.update(transfer(payout, grace)))).rejects.toThrow(
          /is not stored/,
        );
      });

      it("finds a project's transfers not sent yet, and whose are held, oldest first", async () => {
        const [first, second] = [paid(1), paid(2, { minute: 10 })];
        await run(async () => {
          await harness.payouts.insert(first);
          await harness.payouts.insert(second);
        });
        const held = transfer(first, grace, { status: 'held' });
        const failed = transfer(second, ada, {
          minute: 10,
          status: 'failed',
          lastError: 'Your balance is too low.',
        });
        const later = transfer(second, grace, { minute: 11, status: 'held' });
        await run(() => harness.transfers.insert([later, sent(first, ada, 1), failed, held]));

        expect(ids(await harness.transfers.unsent(projectId))).toEqual(ids([held, failed, later]));
        expect(await harness.transfers.unsent(nextId())).toEqual([]);
        expect(ids(await harness.transfers.heldFor(grace))).toEqual(ids([held, later]));
        expect(await harness.transfers.heldFor(ada)).toEqual([]);
      });

      it('counts the transfers held, since the oldest was made, and those that failed (#59)', async () => {
        expect(await harness.transfers.stuck()).toEqual({
          held: { count: 0, oldestAt: null },
          failed: 0,
        });
        const [first, second] = [paid(1), paid(2, { minute: 10 })];
        await run(async () => {
          await harness.payouts.insert(first);
          await harness.payouts.insert(second);
        });
        await run(() =>
          harness.transfers.insert([
            transfer(second, grace, { minute: 11, status: 'held' }),
            transfer(first, grace, { minute: 2, status: 'held' }),
            transfer(second, ada, { minute: 10, status: 'failed', lastError: 'Too low.' }),
            sent(first, ada, 1),
          ]),
        );

        expect(await harness.transfers.stuck()).toEqual({
          held: { count: 2, oldestAt: minutes(2) },
          failed: 1,
        });
      });

      it('lists the transfers sent since a time, whatever became of them, first sent first (#59)', async () => {
        const [first, second] = [paid(1), paid(2, { minute: 10 })];
        await run(async () => {
          await harness.payouts.insert(first);
          await harness.payouts.insert(second);
        });
        const early = sent(first, ada, 1, { minute: 1 });
        const middle = sent(first, grace, 2, { minute: 20 });
        const late = sent(second, ada, 3, { minute: 30, reversedCents: 1_000 });
        const held = transfer(second, grace, { minute: 11, status: 'held' });
        await run(() => harness.transfers.insert([late, held, middle, early]));

        expect(await harness.transfers.sentSince(minutes(20), 10)).toEqual([middle, late]);
        expect(await harness.transfers.sentSince(minutes(0), 2)).toEqual([early, middle]);
        expect(await harness.transfers.sentSince(minutes(31), 10)).toEqual([]);
      });

      it('finds held transfers to remind their members of, once, oldest first', async () => {
        const [first, second] = [paid(1), paid(2, { minute: 10 })];
        await run(async () => {
          await harness.payouts.insert(first);
          await harness.payouts.insert(second);
        });
        const oldest = transfer(first, grace, { status: 'held' });
        const reminded = transfer(first, ada, { status: 'held', heldRemindedAt: minutes(5) });
        const newer = transfer(second, grace, { minute: 10, status: 'held' });
        await run(() => harness.transfers.insert([newer, reminded, oldest]));

        expect(await harness.transfers.heldSince(minutes(10), 10)).toEqual([oldest, newer]);
        expect(await harness.transfers.heldSince(minutes(10), 1)).toEqual([oldest]);
        expect(await harness.transfers.heldSince(minutes(9), 10)).toEqual([oldest]);
      });

      it("lists a member's transfers across payouts, newest first, a page at a time", async () => {
        const payouts = [paid(1), paid(2, { minute: 10 }), paid(3, { minute: 20 })];
        await run(async () => {
          for (const payout of payouts) await harness.payouts.insert(payout);
        });
        const mine = payouts.map((payout, index) =>
          sent(payout, grace, index + 1, { minute: index * 10 }),
        );
        await run(() => harness.transfers.insert([...mine, sent(payouts[0]!, ada, 9)]));

        expect(ids(await harness.transfers.ofUser(grace, page()))).toEqual(
          ids([...mine].reverse()),
        );
        expect(ids(await harness.transfers.ofUser(grace, page({ limit: 1 })))).toEqual(
          ids([mine[2]!, mine[1]!]),
        );
        const after = { createdAt: mine[1]!.createdAt, id: mine[1]!.id };
        expect(await harness.transfers.ofUser(grace, page({ before: after }))).toEqual([mine[0]]);
        expect(await harness.transfers.ofUser(nextId(), page())).toEqual([]);
      });

      it('finds every project whose payouts made a member a transfer, once each, by id', async () => {
        const payouts = [paid(1), paid(2, { minute: 10 })];
        const other = await project();
        const theirs = paid(1, { projectId: other.projectId });
        await run(async () => {
          for (const payout of [...payouts, theirs]) await harness.payouts.insert(payout);
        });
        const inOther = { projectId: other.projectId, membershipId: other.members[grace]! };
        await run(() =>
          harness.transfers.insert([
            sent(payouts[0]!, grace, 1),
            transfer(payouts[1]!, grace, { minute: 10 }),
            sent(theirs, grace, 2, inOther),
            sent(payouts[0]!, ada, 3),
          ]),
        );

        expect(await harness.transfers.projectsOf(grace)).toEqual([projectId, other.projectId]);
        expect(await harness.transfers.projectsOf(ada)).toEqual([projectId]);
        expect(await harness.transfers.projectsOf(nextId())).toEqual([]);
      });
    });

    describe('unwinds', () => {
      it('keeps an unwind with its reversals, and what each took back, in a unit of work', async () => {
        const payout = paid(1);
        await run(() => harness.payouts.insert(payout));
        const [toAda, toGrace] = [sent(payout, ada, 1), sent(payout, grace, 2)];
        await run(() => harness.transfers.insert([toAda, toGrace]));
        const refunded = unwind(payout, 5);
        const back = [reversal(refunded, toAda, ada), reversal(refunded, toGrace, grace)];
        await expect(harness.unwinds.insert(refunded, back)).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
        await run(() => harness.unwinds.insert(refunded, back));

        expect(await harness.unwinds.ofProject(projectId, 'usd')).toEqual([refunded]);
        expect(await harness.unwinds.ofProject(projectId, 'cad')).toEqual([]);
        expect(await harness.unwinds.reversal(back[0]!.id)).toEqual(back[0]);
        expect(await harness.unwinds.reversal(nextId())).toBeNull();

        const carried: TransferReversal = {
          ...back[1]!,
          status: 'carried',
          reversedCents: 1_000,
          carriedCents: 1_500,
          stripeReversalId: 'trr_test_2',
          updatedAt: minutes(6),
        };
        await expect(harness.unwinds.updateReversal(carried)).rejects.toBeInstanceOf(
          UnitOfWorkRequiredError,
        );
        await run(() => harness.unwinds.updateReversal(carried));
        expect(await run(() => harness.unwinds.reversal(carried.id, { forUpdate: true }))).toEqual(
          carried,
        );
        await expect(
          run(() => harness.unwinds.updateReversal(reversal(refunded, null, ada))),
        ).rejects.toThrow(/is not stored/);
      });

      it("lists a project's reversals by currency, and those not taken yet, oldest first", async () => {
        const payout = paid(1);
        await run(() => harness.payouts.insert(payout));
        const toAda = sent(payout, ada, 1);
        await run(() => harness.transfers.insert([toAda]));
        const [first, second] = [unwind(payout, 5), unwind(payout, 6)];
        const firstBack = [
          reversal(first, toAda, ada, {
            status: 'reversed',
            reversedCents: 2_500,
            stripeReversalId: 'trr_test_1',
          }),
          // Grace's transfer sent her nothing: what she owes is carried.
          reversal(first, null, grace, { status: 'carried', carriedCents: 2_500 }),
        ];
        const secondBack = [reversal(second, toAda, ada), reversal(second, null, grace)];
        await run(async () => {
          await harness.unwinds.insert(second, secondBack);
          await harness.unwinds.insert(first, firstBack);
        });

        expect(await harness.unwinds.ofProject(projectId, 'usd')).toEqual([first, second]);
        expect(ids(await harness.unwinds.reversalsOf(projectId, 'usd'))).toEqual(
          ids([...[...firstBack].sort(byId), ...[...secondBack].sort(byId)]),
        );
        expect(await harness.unwinds.reversalsOf(projectId, 'eur')).toEqual([]);
        expect(ids(await harness.unwinds.pending(10))).toEqual(ids([...secondBack].sort(byId)));
        expect(await harness.unwinds.pending(1)).toHaveLength(1);
      });
    });
  });
}

function byId(a: { readonly id: string }, b: { readonly id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
