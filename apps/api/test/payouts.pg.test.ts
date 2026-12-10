import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Terms } from '../src/domain/terms.js';
import type { Payout } from '../src/domain/payouts.js';
import type { Actor } from '../src/domain/users.js';
import { PostgresAgreementRepository } from '../src/infra/db/agreement-repository.js';
import { PostgresCostRepository } from '../src/infra/db/cost-repository.js';
import {
  PostgresIncomeRepository,
  PostgresLedgerRepository,
} from '../src/infra/db/ledger-repository.js';
import { PostgresOutboxRepository } from '../src/infra/db/outbox-repository.js';
import { PostgresPayoutAccountRepository } from '../src/infra/db/payout-account-repository.js';
import {
  PostgresPayoutRepository,
  PostgresPayoutUnwindRepository,
  PostgresTransferRepository,
} from '../src/infra/db/payout-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../src/infra/db/project-repository.js';
import { PostgresSubmissionRepository } from '../src/infra/db/submission-repository.js';
import { PostgresTermsRepository } from '../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../src/infra/db/user-repository.js';
import { MemoryJobQueue } from '../src/infra/memory-job-queue.js';
import { UuidV7Generator } from '../src/infra/uuid-v7.js';
import { reverseTransferJob, sendPayoutJob } from '../src/jobs/payouts.js';
import { Authz } from '../src/services/authz.js';
import { EventRecorder } from '../src/services/events.js';
import { PayoutService } from '../src/services/payouts.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
import { useTestDatabase } from '../src/testing/postgres.js';
import { defaultMoneyTerms } from '../src/testing/terms.js';

const testDatabase = useTestDatabase();

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/**
 * Payouts in Postgres, where the first change saved once `armed` holds its unit of work open,
 * with the project's lock, until `release` opens.
 */
class HeldPayouts extends PostgresPayoutRepository {
  readonly updated = gate();
  readonly release = gate();
  armed = false;

  override async update(payout: Payout): Promise<void> {
    await super.update(payout);
    if (this.armed) {
      this.armed = false;
      this.updated.open();
      await this.release.opened;
    }
  }
}

/**
 * Ada's finished project in Postgres, with Grace and Linus in it, half to her, 30% to Grace and
 * 20% to Linus: a sale of it holds $100, and payout 1, which Ada proposed, waits for Grace's and
 * Linus's approvals.
 */
async function proposed() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  const clock = new FixedClock('2027-03-01T10:00:00.000Z');
  const ids = new UuidV7Generator(() => clock.now().getTime());
  const users = new PostgresUserRepository(unitOfWork);
  const projects = new PostgresProjectRepository(unitOfWork);
  const memberships = new PostgresMembershipRepository(unitOfWork);
  const agreements = new PostgresAgreementRepository(unitOfWork);
  const income = new PostgresIncomeRepository(unitOfWork);
  const ledger = new PostgresLedgerRepository(unitOfWork);
  const payouts = new HeldPayouts(unitOfWork);
  const transfers = new PostgresTransferRepository(unitOfWork);
  const jobs = new MemoryJobQueue({
    clock,
    ids,
    logger: silentLogger,
    queues: [sendPayoutJob, reverseTransferJob],
  });
  const service = new PayoutService({
    unitOfWork,
    authz: new Authz({ projects, memberships }),
    projects,
    memberships,
    agreements,
    submissions: new PostgresSubmissionRepository(unitOfWork),
    costs: new PostgresCostRepository(unitOfWork),
    ledger,
    payouts,
    transfers,
    unwinds: new PostgresPayoutUnwindRepository(unitOfWork),
    payoutAccounts: new PostgresPayoutAccountRepository(unitOfWork),
    payments: null,
    jobs,
    ids,
    events: new EventRecorder({ outbox: new PostgresOutboxRepository(unitOfWork), ids, clock }),
    clock,
    logger: silentLogger,
  });

  const at = new Date('2027-01-01T10:00:00.000Z');
  const person = async (name: string): Promise<Actor> => {
    const id = randomUUID();
    await users.provision({
      id,
      clerkUserId: `user_${id}`,
      email: null,
      emailVerified: false,
      displayName: name,
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    return { userId: id, via: 'web' };
  };
  const [ada, grace, linus] = [await person('ada'), await person('grace'), await person('linus')];
  const projectId = randomUUID();
  const terms: Terms = {
    startDate: null,
    endDate: null,
    notes: null,
    deliverables: [],
    split: [
      { userId: ada.userId, kind: 'share', bps: 5_000 },
      { userId: grace.userId, kind: 'share', bps: 3_000 },
      { userId: linus.userId, kind: 'share', bps: 2_000 },
    ],
    ...defaultMoneyTerms(ada.userId),
  };
  await unitOfWork.run(async () => {
    await projects.insert({
      id: projectId,
      title: 'Night Market',
      description: null,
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
      createdBy: ada.userId,
      createdAt: at,
      updatedAt: at,
      version: 3,
    });
    for (const [index, { userId }, role] of [
      [1, ada, 'owner'],
      [2, grace, 'member'],
      [3, linus, 'member'],
    ] as const) {
      await memberships.insert({
        id: randomUUID(),
        projectId,
        userId,
        role,
        roleId: null,
        refCode: `PAYOUT0${String(index)}`,
        showOnPage: false,
        joinedAt: new Date(at.getTime() + index * 60_000),
        leftAt: null,
      });
    }
    const proposalId = randomUUID();
    await new PostgresTermsRepository(unitOfWork).insert({
      id: proposalId,
      projectId,
      version: 1,
      parentVersion: null,
      proposedBy: ada.userId,
      status: 'accepted',
      ...terms,
      acceptances: [],
      createdAt: at,
      closedAt: at,
    });
    await agreements.insert({
      id: randomUUID(),
      projectId,
      version: 1,
      proposalId,
      proposalVersion: 1,
      effectiveFrom: at,
      ...terms,
      acceptedBy: [ada, grace, linus].map(({ userId }) => ({ userId, acceptedAt: at })),
    });
  });

  /** Someone buys the film for $103, of which Stripe keeps $3. Returns its income line. */
  async function sale(n: number): Promise<string> {
    const incomeId = randomUUID();
    const paidAt = clock.now();
    await unitOfWork.run(async () => {
      await income.insert({
        id: incomeId,
        projectId,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: null,
        paymentIntentId: `pi_test_${String(n)}`,
        chargeId: `ch_test_${String(n)}`,
        amountCents: 10_300,
        currency: 'usd',
        settlement: {
          balanceTransactionId: `txn_test_${String(n)}`,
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
        paidAt,
        recordedAt: paidAt,
        updatedAt: paidAt,
      });
      await ledger.append(
        [
          ['income', 10_300],
          ['fee', -300],
        ].map(([kind, cents]) => ({
          id: randomUUID(),
          projectId,
          kind: kind as 'income' | 'fee',
          cents: cents as number,
          currency: 'usd',
          incomeId,
          memberId: null,
          balanceTransactionId: `txn_test_${String(n)}`,
          occurredAt: paidAt,
          recordedAt: paidAt,
        })),
      );
    });
    clock.advance({ minutes: 1 });
    return incomeId;
  }

  await sale(1);
  const { payout } = await service.propose(ada, projectId);
  clock.advance({ minutes: 1 });
  await service.approve(ada, projectId, payout.id, { statementVersion: 1 });
  clock.advance({ hours: 1 });

  /**
   * Starts `first`, lets it save its change to the payout and hold the project's lock, starts
   * `second` a second later, which waits on that lock, then lets the first finish.
   */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    payouts.armed = true;
    const firstDone = first();
    await payouts.updated.opened;
    clock.advance({ seconds: 1 });
    const secondDone = second();
    await expect
      .poll(async () => {
        const waiting = await db.execute<{ count: number }>(
          sql`select count(*)::int as count from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return waiting.rows[0]?.count;
      })
      .toBe(1);
    payouts.release.open();
    return Promise.allSettled([firstDone, secondDone]);
  }

  /** The project's events recorded, in order. */
  async function recorded(): Promise<string[]> {
    const rows = await db.execute<{ type: string }>(
      sql`select type from outbox_events where project_id = ${projectId} order by position`,
    );
    return rows.rows.map(({ type }) => type);
  }

  return {
    service,
    payouts,
    transfers,
    jobs,
    projectId,
    payout,
    ada,
    grace,
    linus,
    sale,
    race,
    recorded,
  };
}

describe('payouts in Postgres (#40)', () => {
  it('approves a payout once, with one transfer each, when the last two approve at once', async () => {
    const { service, payouts, transfers, projectId, payout, ada, grace, linus, race, recorded } =
      await proposed();

    const [first, second] = await race(
      () => service.approve(grace, projectId, payout.id, { statementVersion: 1 }),
      () => service.approve(linus, projectId, payout.id, { statementVersion: 1 }),
    );

    expect(first).toMatchObject({ status: 'fulfilled', value: { awaiting: [linus.userId] } });
    // The second waited for the first, then saw its approval: it was the last.
    expect(second).toMatchObject({
      status: 'fulfilled',
      value: { payout: { status: 'paying', statementVersion: 1 }, awaiting: [] },
    });
    expect(
      (await payouts.get(projectId, payout.id))?.approvals.map(({ userId }) => userId),
    ).toEqual([ada.userId, grace.userId, linus.userId]);
    // Nobody can receive money yet: each transfer waits for its member's payout account.
    expect(
      (await transfers.ofPayout(payout.id)).map(({ userId, amountCents, status }) => [
        userId,
        amountCents,
        status,
      ]),
    ).toEqual([
      [ada.userId, 5_000, 'held'],
      [grace.userId, 3_000, 'held'],
      [linus.userId, 2_000, 'held'],
    ]);
    expect(await recorded()).toEqual([
      'payout.proposed',
      'payout.member_approved',
      'payout.member_approved',
      'payout.member_approved',
      'transfer.held',
      'transfer.held',
      'transfer.held',
      'payout.approved',
    ]);
  });

  it('refuses an approval of the statement that income changed meanwhile', async () => {
    const { service, payouts, transfers, projectId, payout, grace, linus, sale, race, recorded } =
      await proposed();
    await service.approve(grace, projectId, payout.id, { statementVersion: 1 });
    // Another sale, which Troupe works the payout out again for as it hears of it.
    const incomeId = await sale(2);

    const [first, second] = await race(
      () => service.incomeChanged(projectId, incomeId),
      () => service.approve(linus, projectId, payout.id, { statementVersion: 1 }),
    );

    expect(first).toMatchObject({ status: 'fulfilled' });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { code: 'payout_statement_superseded', details: { statementVersion: 2 } },
    });
    expect(await payouts.get(projectId, payout.id)).toMatchObject({
      status: 'proposed',
      statementVersion: 2,
      statement: { heldCents: 20_000 },
      approvals: [],
    });
    expect(await transfers.ofPayout(payout.id)).toEqual([]);
    expect(await recorded()).toEqual([
      'payout.proposed',
      'payout.member_approved',
      'payout.member_approved',
      'payout.restated',
    ]);
  });
});
