import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresContributionRepository } from '../../src/infra/db/contribution-repository.js';
import { PostgresCostRepository } from '../../src/infra/db/cost-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { contributionContract } from './contributions.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    contributions: new PostgresContributionRepository(unitOfWork),
    unitOfWork,
    costs: new PostgresCostRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

contributionContract('postgres', harness);

describe('contributions in Postgres', () => {
  const at = new Date('2027-02-01T10:00:00.000Z');
  const later = new Date(at.getTime() + 60_000);

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  async function count(table: string): Promise<number | undefined> {
    const { db } = testDatabase.database;
    return (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`)))
      .rows[0]?.n;
  }

  /** Ada's active project, and Grace's cost for it, collecting, in an empty database. */
  async function collecting() {
    const { users, projects, costs, unitOfWork } = await harness();
    const [ada, grace, projectId, costId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    for (const [userId, name] of [
      [ada, 'Ada'],
      [grace, 'Grace'],
    ] as const) {
      await users.provision({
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
    await unitOfWork.run(async () => {
      await projects.insert({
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
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      await costs.insert({
        id: costId,
        projectId,
        taskId: null,
        proposedBy: grace,
        purpose: 'Studio rental',
        totalCents: 20_000,
        currency: 'usd',
        deadline: later,
        buyerId: grace,
        receiptRequired: true,
        shares: [
          { userId: ada, amountCents: 10_000 },
          { userId: grace, amountCents: 10_000 },
        ],
        version: 1,
        versionBy: grace,
        approvals: [
          { userId: ada, at },
          { userId: grace, at },
        ],
        status: 'funding',
        decidedBy: ada,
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
      });
    });
    return { ada, grace, projectId, costId };
  }

  it('refuse a contribution outside the rules', async () => {
    const { ada, grace, projectId, costId } = await collecting();
    const contribution = ({
      id = randomUUID(),
      userId = ada,
      amountCents = 10_000,
      currency = 'usd',
      status = 'requested',
      checkoutSessionId = null as string | null,
      checkoutExpiresAt = null as Date | null,
      payAttempts = 0,
      paymentIntentId = null as string | null,
      chargeId = null as string | null,
      feeCents = null as number | null,
      paidAt = null as Date | null,
      cancelledAt = null as Date | null,
      refundedAt = null as Date | null,
      updatedAt = at,
    } = {}) => sql`
      insert into cost_contributions
        (id, cost_id, project_id, user_id, amount_cents, currency, status, checkout_session_id,
         checkout_expires_at, pay_attempts, payment_intent_id, charge_id, fee_cents, paid_at,
         cancelled_at, refunded_at, created_at, updated_at)
      values (${id}, ${costId}, ${projectId}, ${userId}, ${amountCents}, ${currency}, ${status},
              ${checkoutSessionId}, ${checkoutExpiresAt}, ${payAttempts}, ${paymentIntentId},
              ${chargeId}, ${feeCents}, ${paidAt}, ${cancelledAt}, ${refundedAt}, ${at},
              ${updatedAt})`;

    for (const broken of [
      { status: 'owed' },
      { amountCents: 0 },
      { currency: 'jpy' },
      { payAttempts: -1 },
      // A Checkout has its expiry,
      { checkoutSessionId: 'cs_test_1' },
      { checkoutExpiresAt: later },
      // a paid share its payment, and only a paid one,
      { status: 'paid', paymentIntentId: 'pi_test_1' },
      { status: 'paid', paidAt: later },
      { paymentIntentId: 'pi_test_1', paidAt: later },
      // a cancelled one when,
      { status: 'cancelled' },
      { cancelledAt: later },
      // and what Stripe kept, with its charge, once paid.
      { status: 'paid', paymentIntentId: 'pi_test_1', paidAt: later, chargeId: 'ch_test_1' },
      { status: 'paid', paymentIntentId: 'pi_test_1', paidAt: later, feeCents: 320 },
      { chargeId: 'ch_test_1', feeCents: 320 },
      {
        status: 'paid',
        paymentIntentId: 'pi_test_1',
        paidAt: later,
        chargeId: 'ch_test_1',
        feeCents: -1,
      },
      { updatedAt: new Date(at.getTime() - 1) },
    ]) {
      expect(await refused(contribution(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const fine of [
      { checkoutSessionId: 'cs_test_1', checkoutExpiresAt: later, payAttempts: 1 },
      {
        userId: grace,
        status: 'refunded',
        paymentIntentId: 'pi_test_1',
        paidAt: later,
        chargeId: 'ch_test_1',
        feeCents: 0,
        refundedAt: later,
      },
    ]) {
      expect(await refused(contribution(fine)), JSON.stringify(fine)).toBeUndefined();
    }
    // One per member and cost, and one per Checkout and payment.
    expect(await refused(contribution())).toBe('23505');
    expect(
      await refused(sql`
      update cost_contributions set checkout_session_id = 'cs_test_1',
        checkout_expires_at = ${later}
      where user_id = ${grace}`),
    ).toBe('23505');
    expect(await cascadesWithoutIndex(testDatabase.database, ['cost_contributions'])).toEqual([]);
  });

  it("refuse a share's money going anywhere outside the rules (#44)", async () => {
    const { ada, grace, projectId, costId } = await collecting();
    type Row = Readonly<{
      userId?: string;
      status?: string;
      chargeId?: string | null;
      transferId?: string | null;
      releasedAt?: Date | null;
      refundId?: string | null;
      refundedAt?: Date | null;
    }>;
    const share = (row: Row = {}) => {
      const chargeId = row.chargeId === undefined ? 'ch_test_1' : row.chargeId;
      return sql`
        insert into cost_contributions
          (id, cost_id, project_id, user_id, amount_cents, currency, status, pay_attempts,
           payment_intent_id, charge_id, fee_cents, paid_at, transfer_id, released_at, refund_id,
           refunded_at, created_at, updated_at)
        values (${randomUUID()}, ${costId}, ${projectId}, ${row.userId ?? ada}, 10000, 'usd',
                ${row.status ?? 'paid'}, 1, ${`pi_test_${randomUUID()}`}, ${chargeId},
                ${chargeId === null ? null : 320}, ${at}, ${row.transferId ?? null},
                ${row.releasedAt ?? null}, ${row.refundId ?? null}, ${row.refundedAt ?? null},
                ${at}, ${later})`;
    };
    const clear = sql`delete from cost_contributions where cost_id = ${costId}`;

    for (const broken of [
      // Released only once paid and settled, with its transfer if one was sent,
      { releasedAt: later, chargeId: null },
      { status: 'refunded', refundedAt: later, releasedAt: later },
      { transferId: 'tr_test_1' },
      // and refunded once, saying when, with its refund if one was due.
      { status: 'refunded' },
      { refundedAt: later },
      { refundId: 're_test_1' },
    ]) {
      expect(await refused(share(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const fine of [
      { releasedAt: later },
      { transferId: 'tr_test_1', releasedAt: later },
      { status: 'refunded', refundedAt: later },
      { status: 'refunded', refundId: 're_test_1', refundedAt: later },
    ]) {
      expect(await refused(share(fine)), JSON.stringify(fine)).toBeUndefined();
      await testDatabase.database.db.execute(clear);
    }
    // One share per transfer and per refund.
    const sent = { transferId: 'tr_test_1', releasedAt: later };
    expect(await refused(share(sent))).toBeUndefined();
    expect(await refused(share({ ...sent, userId: grace }))).toBe('23505');
    const back = { status: 'refunded', refundId: 're_test_1', refundedAt: later };
    await testDatabase.database.db.execute(clear);
    expect(await refused(share(back))).toBeUndefined();
    expect(await refused(share({ ...back, userId: grace }))).toBe('23505');
  });

  it('refuse a cost funded without saying when, or before it was', async () => {
    const { projectId, costId } = await collecting();
    expect(await refused(sql`update costs set status = 'funded' where id = ${costId}`)).toBe(
      '23514',
    );
    expect(await refused(sql`update costs set funded_at = ${later} where id = ${costId}`)).toBe(
      '23514',
    );
    expect(
      await refused(
        sql`update costs set status = 'funded', funded_at = ${later} where id = ${costId}`,
      ),
    ).toBeUndefined();
    // A funded cost cancelled later keeps when it was funded.
    expect(
      await refused(sql`
        update costs set status = 'cancelled', lapse_reason = 'member_left', decided_by = null,
          decided_at = ${later}
        where id = ${costId}`),
    ).toBeUndefined();
    expect(projectId).toBeDefined();
  });

  it('go with their cost, and with its project', async () => {
    const { db } = testDatabase.database;
    const insert = (ids: { ada: string; projectId: string; costId: string }) => sql`
      insert into cost_contributions
        (id, cost_id, project_id, user_id, amount_cents, currency, status, pay_attempts,
         created_at, updated_at)
      values (${randomUUID()}, ${ids.costId}, ${ids.projectId}, ${ids.ada}, 10000, 'usd',
              'requested', 0, ${at}, ${at})`;
    const studio = await collecting();
    await db.execute(insert(studio));
    await db.execute(sql`delete from costs where id = ${studio.costId}`);
    expect(await count('cost_contributions')).toBe(0);

    const lights = await collecting();
    await db.execute(insert(lights));
    expect(await count('cost_contributions')).toBe(1);
    await db.execute(sql`delete from projects where id = ${lights.projectId}`);
    expect(await count('cost_contributions')).toBe(0);
  });
});
