import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Contribution } from '../src/domain/contributions.js';
import type { Cost } from '../src/domain/costs.js';
import { PostgresContributionRepository } from '../src/infra/db/contribution-repository.js';
import { PostgresCostChangeRepository } from '../src/infra/db/cost-change-repository.js';
import { PostgresCostRepository } from '../src/infra/db/cost-repository.js';
import { PostgresLedgerRepository } from '../src/infra/db/ledger-repository.js';
import { PostgresOutboxRepository } from '../src/infra/db/outbox-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../src/infra/db/user-repository.js';
import { MemoryJobQueue } from '../src/infra/memory-job-queue.js';
import { UuidV7Generator } from '../src/infra/uuid-v7.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
} from '../src/jobs/contributions.js';
import { releaseCostJob } from '../src/jobs/costs.js';
import { ContributionService } from '../src/services/contributions.js';
import { CostHistory } from '../src/services/cost-history.js';
import { EventRecorder } from '../src/services/events.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
import { FakePayments } from '../src/testing/payments.js';
import { useTestDatabase } from '../src/testing/postgres.js';
import { TEST_WEB_ORIGIN } from '../src/testing/web-origin.js';

const testDatabase = useTestDatabase();

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/**
 * Contributions in Postgres, where the first one saved holds its unit of work open, with the
 * project's lock, until `release` opens.
 */
class HeldContributions extends PostgresContributionRepository {
  readonly updated = gate();
  readonly release = gate();
  #updates = 0;

  override async update(contribution: Contribution): Promise<void> {
    await super.update(contribution);
    this.#updates += 1;
    if (this.#updates === 1) {
      this.updated.open();
      await this.release.opened;
    }
  }
}

/**
 * Ada owns an active project in Postgres, with Grace and Linus in it. Grace's $300 studio, which
 * she buys, was approved, and Troupe asked Ada and Linus for $100 each: each opened a Checkout.
 */
async function collecting() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  const clock = new FixedClock('2027-02-01T10:00:00.000Z');
  const ids = new UuidV7Generator(() => clock.now().getTime());
  const users = new PostgresUserRepository(unitOfWork);
  const projects = new PostgresProjectRepository(unitOfWork);
  const memberships = new PostgresMembershipRepository(unitOfWork);
  const costs = new PostgresCostRepository(unitOfWork);
  const contributions = new HeldContributions(unitOfWork);
  const stripe = new FakePayments();
  const jobs = new MemoryJobQueue({
    clock,
    ids,
    logger: silentLogger,
    queues: [fundCostJob, settleContributionJob, expireContributionCheckoutJob, releaseCostJob],
  });
  const service = new ContributionService({
    unitOfWork,
    costs,
    contributions,
    projects,
    ledger: new PostgresLedgerRepository(unitOfWork),
    payments: stripe,
    jobs,
    history: new CostHistory({ changes: new PostgresCostChangeRepository(unitOfWork), ids }),
    ids,
    events: new EventRecorder({ outbox: new PostgresOutboxRepository(unitOfWork), ids, clock }),
    clock,
    logger: silentLogger,
    webUrl: TEST_WEB_ORIGIN,
  });

  const at = clock.now();
  const person = async (name: string): Promise<string> => {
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
    return id;
  };
  const [ada, grace, linus] = [await person('ada'), await person('grace'), await person('linus')];
  const projectId = randomUUID();
  const cost: Cost = {
    id: randomUUID(),
    projectId,
    taskId: null,
    proposedBy: grace,
    purpose: 'Studio rental',
    totalCents: 30_000,
    currency: 'usd',
    deadline: new Date(at.getTime() + 14 * 24 * 60 * 60_000),
    buyerId: grace,
    receiptRequired: true,
    shares: [ada, grace, linus].map((userId) => ({ userId, amountCents: 10_000 })),
    version: 1,
    versionBy: grace,
    approvals: [ada, grace, linus].map((userId) => ({ userId, at })),
    status: 'funding',
    decidedBy: linus,
    decidedAt: at,
    reason: null,
    lapseReason: null,
    fundedAt: null,
    releaseHeldAt: null,
    releasedAt: null,
    receipt: null,
    receiptRemindedAt: null,
    refundedAt: null,
    createdAt: at,
    updatedAt: at,
  };
  const sessions = new Map<string, string>();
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
      status: 'active',
      activatedAt: at,
      completedAt: null,
      cancelledAt: null,
      createdBy: ada,
      createdAt: at,
      updatedAt: at,
      version: 2,
    });
    for (const [index, userId, role] of [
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
        refCode: `SHARES0${String(index)}`,
        showOnPage: false,
        joinedAt: new Date(at.getTime() + index * 60_000),
        leftAt: null,
      });
    }
    await costs.insert(cost);
  });
  for (const userId of [ada, linus]) {
    const contributionId = randomUUID();
    const checkout = await stripe.createPaymentCheckout({
      customerId: null,
      amountCents: 10_000,
      currency: 'usd',
      description: 'Share of Studio rental',
      successUrl: TEST_WEB_ORIGIN,
      cancelUrl: TEST_WEB_ORIGIN,
      expiresAt: new Date(at.getTime() + 24 * 60 * 60_000),
      metadata: { troupe_contribution_id: contributionId, troupe_cost_id: cost.id },
      paymentMetadata: {},
      idempotencyKey: contributionId,
    });
    sessions.set(userId, checkout.id);
    await unitOfWork.run(() =>
      contributions.insert({
        id: contributionId,
        costId: cost.id,
        projectId,
        userId,
        amountCents: 10_000,
        currency: 'usd',
        status: 'requested',
        checkoutSessionId: checkout.id,
        checkoutExpiresAt: checkout.expiresAt,
        payAttempts: 1,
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
        createdAt: at,
        updatedAt: at,
      }),
    );
  }
  clock.advance({ hours: 1 });

  /**
   * Starts `first`, lets it save a contribution and hold the project's lock, starts `second`,
   * which waits on that lock, then lets the first finish.
   */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const firstDone = first();
    await contributions.updated.opened;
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
    contributions.release.open();
    return Promise.allSettled([firstDone, secondDone]);
  }

  /** Each member's contribution's status. */
  async function statuses(): Promise<Record<string, string>> {
    const shares = await contributions.ofCost(cost.id);
    return Object.fromEntries(shares.map(({ userId, status }) => [userId, status]));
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
    costs,
    contributions,
    stripe,
    cost,
    sessions,
    ada,
    linus,
    race,
    statuses,
    recorded,
  };
}

describe('collecting shares in Postgres (#43)', () => {
  it('funds a cost exactly once when the last two shares are paid at the same time', async () => {
    const { service, costs, stripe, cost, sessions, ada, linus, race, statuses, recorded } =
      await collecting();
    const [adaSession, linusSession] = [sessions.get(ada)!, sessions.get(linus)!];
    stripe.payCheckout(adaSession);
    stripe.payCheckout(linusSession);

    const results = await race(
      () => service.syncCheckout(adaSession),
      () => service.syncCheckout(linusSession),
    );

    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await costs.get(cost.projectId, cost.id)).toMatchObject({ status: 'funded' });
    expect(await statuses()).toEqual({ [ada]: 'paid', [linus]: 'paid' });
    expect(await recorded()).toEqual(['contribution.paid', 'contribution.paid', 'cost.funded']);
  });

  it('records a payment once when Stripe says so twice at the same time', async () => {
    const { service, contributions, stripe, cost, sessions, ada, linus, race, statuses, recorded } =
      await collecting();
    const session = sessions.get(ada)!;
    const paymentIntentId = stripe.payCheckout(session);

    const results = await race(
      () => service.syncCheckout(session),
      () => service.syncCheckout(session),
    );

    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
    expect(
      (await contributions.ofCost(cost.id)).find(({ userId }) => userId === ada),
    ).toMatchObject({ status: 'paid', paymentIntentId });
    expect(await statuses()).toEqual({ [ada]: 'paid', [linus]: 'requested' });
    expect(await recorded()).toEqual(['contribution.paid']);
  });
});
