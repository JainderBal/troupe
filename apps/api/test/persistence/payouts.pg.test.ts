import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Payout } from '../../src/domain/payouts.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresIncomeRepository } from '../../src/infra/db/ledger-repository.js';
import {
  PostgresPayoutRepository,
  PostgresPayoutUnwindRepository,
  PostgresTransferRepository,
} from '../../src/infra/db/payout-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { payoutContract } from './payouts.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    payouts: new PostgresPayoutRepository(unitOfWork),
    transfers: new PostgresTransferRepository(unitOfWork),
    unwinds: new PostgresPayoutUnwindRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    memberships: new PostgresMembershipRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
    income: new PostgresIncomeRepository(unitOfWork),
  };
}

payoutContract('postgres', harness);

describe('payouts in Postgres', () => {
  const at = new Date('2027-03-01T10:00:00.000Z');
  const later = new Date(at.getTime() + 60_000);
  const before = new Date(at.getTime() - 1);

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Ada and Grace, and Ada's done project, with both of them in it, and a sale of it. */
  async function project() {
    const repositories = await harness();
    const [ada, grace] = [randomUUID(), randomUUID()];
    for (const [userId, name] of [
      [ada, 'Ada'],
      [grace, 'Grace'],
    ] as const) {
      await repositories.users.provision({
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
    }
    const [projectId, incomeId] = [randomUUID(), randomUUID()];
    const members = { [ada]: randomUUID(), [grace]: randomUUID() };
    await repositories.unitOfWork.run(async () => {
      await repositories.projects.insert({
        id: projectId,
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
        await repositories.memberships.insert({
          id: members[userId]!,
          projectId,
          userId,
          role,
          roleId: null,
          refCode: `P${members[userId]!.slice(-7).toUpperCase()}`,
          showOnPage: false,
          joinedAt: at,
          leftAt: null,
        });
      }
      await repositories.income.insert({
        id: incomeId,
        projectId,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: null,
        paymentIntentId: 'pi_test_1',
        chargeId: 'ch_test_1',
        amountCents: 10_300,
        currency: 'usd',
        settlement: {
          balanceTransactionId: 'txn_test_1',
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
      });
    });
    return { ...repositories, ada, grace, projectId, members, incomeId };
  }

  type PayoutRow = Readonly<{
    id?: string;
    number?: number;
    currency?: string;
    status?: string;
    statementVersion?: number;
    declinedBy?: string | null;
    comment?: string | null;
    approvedAt?: Date | null;
    declinedAt?: Date | null;
    paidAt?: Date | null;
    updatedAt?: Date;
  }>;

  function payoutIn(projectId: string) {
    return (row: PayoutRow = {}) => sql`
      insert into payouts (id, project_id, number, currency, status, statement_version, statement,
                           proposed_by, declined_by, comment, approved_at, declined_at, paid_at,
                           created_at, updated_at)
      values (${row.id ?? randomUUID()}, ${projectId}, ${row.number ?? 1},
              ${row.currency ?? 'usd'}, ${row.status ?? 'proposed'}, ${row.statementVersion ?? 1},
              '{}'::jsonb, null, ${row.declinedBy ?? null}, ${row.comment ?? null},
              ${row.approvedAt ?? null}, ${row.declinedAt ?? null}, ${row.paidAt ?? null}, ${at},
              ${row.updatedAt ?? at})`;
  }

  /** Payout `number` of the project, paid. Returns its id. */
  async function paidPayout(projectId: string, number: number): Promise<string> {
    const payoutId = randomUUID();
    await testDatabase.database.db.execute(
      payoutIn(projectId)({
        id: payoutId,
        number,
        status: 'paid',
        approvedAt: at,
        paidAt: later,
      }),
    );
    return payoutId;
  }

  it('refuse a payout or an approval outside the rules', async () => {
    const { grace, projectId } = await project();
    const payout = payoutIn(projectId);
    const approved = { approvedAt: later };
    const declined = { status: 'declined', declinedBy: grace, declinedAt: later, comment: 'No.' };

    for (const broken of [
      { status: 'paused' },
      { currency: 'jpy' },
      { number: 0 },
      { statementVersion: 0 },
      // Approved once everyone did, and paid once every transfer went,
      { ...approved },
      { status: 'approved' },
      { status: 'paid', ...approved },
      { status: 'paying', ...approved, paidAt: later },
      // declined by someone, who says why in 1 to 1,000 characters,
      { ...declined, declinedAt: null },
      { ...declined, declinedBy: null },
      { ...declined, comment: null },
      { ...declined, comment: '' },
      { ...declined, comment: 'x'.repeat(1_001) },
      { comment: 'Why not.' },
      { updatedAt: before },
    ]) {
      expect(await refused(payout(broken)), JSON.stringify(broken)).toBe('23514');
    }
    const kept = randomUUID();
    for (const fine of [
      { id: kept },
      { number: 2, status: 'approved', ...approved },
      { number: 3, status: 'paying', ...approved },
      { number: 4, status: 'paid', ...approved, paidAt: later },
      { number: 5, ...declined, comment: 'x'.repeat(1_000) },
      // One waits for approval in each currency.
      { number: 6, currency: 'cad' },
    ]) {
      expect(await refused(payout(fine)), JSON.stringify(fine)).toBeUndefined();
    }
    expect(await refused(payout({ number: 1, status: 'approved', ...approved }))).toBe('23505');
    expect(await refused(payout({ number: 7 }))).toBe('23505');

    const approval = (version: number) => sql`
      insert into payout_approvals (payout_id, statement_version, user_id, approved_at)
      values (${kept}, ${version}, ${grace}, ${at})`;
    expect(await refused(approval(1))).toBeUndefined();
    expect(await refused(approval(1))).toBe('23505');
    expect(await refused(approval(2))).toBeUndefined();
  });

  it('refuse a transfer outside the rules', async () => {
    const { ada, grace, projectId, members } = await project();
    const [first, second, third] = [
      await paidPayout(projectId, 1),
      await paidPayout(projectId, 2),
      await paidPayout(projectId, 3),
    ];
    type Row = Readonly<{
      payoutId?: string;
      userId?: string;
      amountCents?: number;
      costRepaidCents?: number;
      currency?: string;
      status?: string;
      stripeTransferId?: string | null;
      reversedCents?: number;
      lastError?: string | null;
      sentAt?: Date | null;
      updatedAt?: Date;
    }>;
    const transfer = (row: Row = {}) => {
      const userId = row.userId ?? ada;
      return sql`
        insert into transfers (id, payout_id, project_id, user_id, membership_id, amount_cents,
                               cost_repaid_cents, currency, status, stripe_transfer_id,
                               reversed_cents, last_error, sent_at, created_at, updated_at)
        values (${randomUUID()}, ${row.payoutId ?? first}, ${projectId}, ${userId},
                ${members[userId]}, ${row.amountCents ?? 5_000}, ${row.costRepaidCents ?? 0},
                ${row.currency ?? 'usd'}, ${row.status ?? 'pending'},
                ${row.stripeTransferId ?? null}, ${row.reversedCents ?? 0},
                ${row.lastError ?? null}, ${row.sentAt ?? null}, ${at}, ${row.updatedAt ?? at})`;
    };
    const sent = { status: 'sent', stripeTransferId: 'tr_test_1', sentAt: later };

    for (const broken of [
      { status: 'lost' },
      { currency: 'jpy' },
      { amountCents: -1 },
      // What it repays of costs is part of what it sends,
      { costRepaidCents: -1 },
      { costRepaidCents: 5_001 },
      // sent once, with Stripe's id, and what came back never more than it sent,
      { status: 'sent' },
      { ...sent, status: 'pending' },
      { ...sent, sentAt: null },
      { ...sent, stripeTransferId: 'po_test_1' },
      { ...sent, status: 'partially_reversed', reversedCents: 5_001 },
      { reversedCents: 1 },
      // and why Stripe refused it in 1 to 1,000 characters.
      { status: 'failed', lastError: '' },
      { status: 'failed', lastError: 'x'.repeat(1_001) },
      { updatedAt: before },
    ]) {
      expect(await refused(transfer(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const fine of [
      {},
      { userId: grace, status: 'held', costRepaidCents: 5_000 },
      { payoutId: second, ...sent, status: 'partially_reversed', reversedCents: 5_000 },
      { payoutId: second, userId: grace, status: 'failed', lastError: 'x'.repeat(1_000) },
    ]) {
      expect(await refused(transfer(fine)), JSON.stringify(fine)).toBeUndefined();
    }
    // One for each member of a payout, and one for each of Stripe's.
    expect(await refused(transfer({ status: 'held' }))).toBe('23505');
    expect(await refused(transfer({ payoutId: third, ...sent }))).toBe('23505');
  });

  it('refuse an unwind or a reversal outside the rules', async () => {
    const { ada, grace, projectId, incomeId } = await project();
    const payoutId = await paidPayout(projectId, 1);
    const unwind = ({ id = randomUUID(), cents = 5_000, currency = 'usd' } = {}) => sql`
      insert into payout_unwinds (id, payout_id, project_id, income_id, currency, cents, lines,
                                  created_at)
      values (${id}, ${payoutId}, ${projectId}, ${incomeId}, ${currency}, ${cents},
              '[]'::jsonb, ${at})`;
    expect(await refused(unwind({ cents: 0 }))).toBe('23514');
    expect(await refused(unwind({ currency: 'jpy' }))).toBe('23514');
    const unwindId = randomUUID();
    expect(await refused(unwind({ id: unwindId }))).toBeUndefined();

    type Row = Readonly<{
      userId?: string;
      currency?: string;
      cents?: number;
      reversedCents?: number;
      carriedCents?: number;
      stripeReversalId?: string | null;
      status?: string;
      updatedAt?: Date;
    }>;
    const reversal = (row: Row = {}) => sql`
      insert into transfer_reversals (id, unwind_id, payout_id, project_id, user_id, transfer_id,
                                      currency, cents, reversed_cents, carried_cents,
                                      stripe_reversal_id, status, created_at, updated_at)
      values (${randomUUID()}, ${unwindId}, ${payoutId}, ${projectId}, ${row.userId ?? ada}, null,
              ${row.currency ?? 'usd'}, ${row.cents ?? 2_500}, ${row.reversedCents ?? 0},
              ${row.carriedCents ?? 0}, ${row.stripeReversalId ?? null},
              ${row.status ?? 'pending'}, ${at}, ${row.updatedAt ?? at})`;
    const reversed = { status: 'reversed', reversedCents: 2_500, stripeReversalId: 'trr_test_1' };

    for (const broken of [
      { status: 'lost' },
      { currency: 'jpy' },
      { cents: 0 },
      // Nothing done while pending,
      { reversedCents: 1 },
      { carriedCents: 1 },
      // then what came back and what is carried make up all of it,
      { ...reversed, reversedCents: 2_000 },
      { ...reversed, reversedCents: 1_000, carriedCents: 1_500 },
      { status: 'carried', reversedCents: 2_500 },
      { status: 'carried', reversedCents: -500, carriedCents: 3_000 },
      { ...reversed, stripeReversalId: 'tr_test_1' },
      { updatedAt: before },
    ]) {
      expect(await refused(reversal(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const fine of [
      {},
      { userId: grace, status: 'carried', reversedCents: 1_000, carriedCents: 1_500 },
    ]) {
      expect(await refused(reversal(fine)), JSON.stringify(fine)).toBeUndefined();
    }
    // One for each member of an unwind.
    expect(await refused(reversal(reversed))).toBe('23505');

    expect(
      await cascadesWithoutIndex(testDatabase.database, [
        'payouts',
        'payout_approvals',
        'transfers',
        'payout_unwinds',
        'transfer_reversals',
      ]),
    ).toEqual([]);
  });

  it("keeps every version's approvals, as the record of who approved what", async () => {
    const { payouts, unitOfWork, ada, grace, projectId, incomeId } = await project();
    const payout: Payout = {
      id: randomUUID(),
      projectId,
      number: 1,
      currency: 'usd',
      status: 'proposed',
      statementVersion: 1,
      statement: {
        currency: 'usd',
        heldCents: 10_000,
        income: [{ incomeId, agreementVersion: 1, cents: 10_000 }],
        lines: [],
        payees: [],
      },
      proposedBy: ada,
      approvals: [{ userId: ada, at }],
      declinedBy: null,
      comment: null,
      approvedAt: null,
      declinedAt: null,
      paidAt: null,
      createdAt: at,
      updatedAt: at,
    };
    await unitOfWork.run(() => payouts.insert(payout));
    const restated: Payout = {
      ...payout,
      statementVersion: 2,
      approvals: [{ userId: grace, at: later }],
      updatedAt: later,
    };
    await unitOfWork.run(() => payouts.update(restated));

    expect((await payouts.get(projectId, payout.id))?.approvals).toEqual([
      { userId: grace, at: later },
    ]);
    const { rows } = await testDatabase.database.db.execute<{
      statement_version: number;
      user_id: string;
    }>(sql`select statement_version, user_id from payout_approvals order by statement_version`);
    expect(rows).toEqual([
      { statement_version: 1, user_id: ada },
      { statement_version: 2, user_id: grace },
    ]);
  });

  it('keeps a project with payouts: money records outlive nothing', async () => {
    const { projectId } = await project();
    await paidPayout(projectId, 1);
    await testDatabase.database.db.execute(sql`delete from income where project_id = ${projectId}`);

    expect(await refused(sql`delete from projects where id = ${projectId}`)).toBe('23503');
  });
});
