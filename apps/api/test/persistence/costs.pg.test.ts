import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Cost } from '../../src/domain/costs.js';
import { PostgresCostChangeRepository } from '../../src/infra/db/cost-change-repository.js';
import { PostgresCostRepository } from '../../src/infra/db/cost-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { costContract } from './costs.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    costs: new PostgresCostRepository(unitOfWork),
    changes: new PostgresCostChangeRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    tasks: new PostgresTaskRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

costContract('postgres', harness);

describe('shared costs in Postgres', () => {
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

  /** Ada and Grace, and an active project of Ada's, in an empty database. */
  async function project() {
    const repositories = await harness();
    const { users, projects, unitOfWork } = repositories;
    const [ada, grace] = [randomUUID(), randomUUID()];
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
    const projectId = randomUUID();
    await unitOfWork.run(() =>
      projects.insert({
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
      }),
    );
    return { ...repositories, ada, grace, projectId };
  }

  /** Ada's open cost, which Grace and she split. */
  function proposed(projectId: string, ada: string, grace: string): Cost {
    return {
      id: randomUUID(),
      projectId,
      taskId: null,
      proposedBy: ada,
      purpose: 'Studio rental',
      totalCents: 30_000,
      currency: 'usd',
      deadline: new Date(at.getTime() + 7 * 24 * 60 * 60_000),
      buyerId: ada,
      receiptRequired: true,
      shares: [
        { userId: ada, amountCents: 15_000 },
        { userId: grace, amountCents: 15_000 },
      ],
      version: 1,
      versionBy: ada,
      approvals: [{ userId: ada, at }],
      status: 'open',
      decidedBy: null,
      decidedAt: null,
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
  }

  it('refuse a cost, a share or an approval outside the rules', async () => {
    const { ada, grace, projectId } = await project();
    const cost = ({
      purpose = 'Studio rental',
      totalCents = 30_000,
      currency = 'usd',
      version = 1,
      status = 'open',
      decidedBy = null as string | null,
      decidedAt = null as Date | null,
      reason = null as string | null,
      lapseReason = null as string | null,
      updatedAt = at,
      id = randomUUID(),
    } = {}) => sql`
      insert into costs
        (id, project_id, task_id, proposed_by, purpose, total_cents, currency, deadline, buyer_id,
         receipt_required, version, version_by, status, decided_by, decided_at, reason,
         lapse_reason, created_at, updated_at)
      values (${id}, ${projectId}, null, ${ada}, ${purpose}, ${totalCents}, ${currency}, ${later},
              ${ada}, true, ${version}, ${ada}, ${status}, ${decidedBy}, ${decidedAt}, ${reason},
              ${lapseReason}, ${at}, ${updatedAt})`;

    for (const broken of [
      { status: 'paused', decidedBy: grace, decidedAt: later },
      { purpose: '' },
      { purpose: 'x'.repeat(201) },
      { totalCents: 99 },
      { currency: 'jpy' },
      { version: 0 },
      // Open until everyone approves, someone ends it, or Troupe does,
      { decidedAt: later },
      { decidedBy: grace },
      { status: 'approved', decidedAt: later },
      { status: 'approved', decidedBy: grace },
      // saying why when someone declines or cancels it, and only then,
      { reason: 'Why not.' },
      { status: 'declined', decidedBy: grace, decidedAt: later },
      { status: 'declined', decidedBy: grace, decidedAt: later, reason: '' },
      { status: 'declined', decidedBy: grace, decidedAt: later, reason: 'x'.repeat(1_001) },
      { status: 'approved', decidedBy: grace, decidedAt: later, reason: 'Fine.' },
      // and by no one when Troupe cancels it, with its own reason.
      { status: 'cancelled', decidedBy: grace, decidedAt: later, lapseReason: 'member_left' },
      { status: 'cancelled', decidedAt: later, lapseReason: 'member_left', reason: 'Gone.' },
      { status: 'cancelled', decidedAt: later, lapseReason: 'bored' },
      { status: 'approved', decidedBy: grace, decidedAt: later, lapseReason: 'member_left' },
      { updatedAt: new Date(at.getTime() - 1) },
    ]) {
      expect(await refused(cost(broken)), JSON.stringify(broken)).toBe('23514');
    }
    const kept = randomUUID();
    for (const fine of [
      { id: kept },
      { purpose: 'x'.repeat(200), totalCents: 100 },
      { status: 'approved', decidedBy: grace, decidedAt: later },
      { status: 'declined', decidedBy: grace, decidedAt: later, reason: 'x'.repeat(1_000) },
      { status: 'cancelled', decidedBy: ada, decidedAt: later, reason: 'Not needed.' },
      { status: 'cancelled', decidedAt: later, lapseReason: 'project_completed' },
    ]) {
      expect(await refused(cost(fine)), JSON.stringify(fine)).toBeUndefined();
    }

    const share = (userId: string, amountCents: number) => sql`
      insert into cost_shares (cost_id, user_id, amount_cents, position)
      values (${kept}, ${userId}, ${amountCents}, 0)`;
    expect(await refused(share(ada, -1))).toBe('23514');
    expect(await refused(share(ada, 0))).toBeUndefined();
    expect(await refused(share(ada, 100))).toBe('23505');

    const approval = (version: number) => sql`
      insert into cost_approvals (cost_id, version, user_id, approved_at)
      values (${kept}, ${version}, ${grace}, ${at})`;
    expect(await refused(approval(1))).toBeUndefined();
    expect(await refused(approval(1))).toBe('23505');
    expect(await refused(approval(2))).toBeUndefined();

    expect(
      await cascadesWithoutIndex(testDatabase.database, ['costs', 'cost_shares', 'cost_approvals']),
    ).toEqual([]);
  });

  it('refuse where its money went outside the rules (#44)', async () => {
    const { ada, grace, projectId } = await project();
    type Row = Readonly<{
      status?: string;
      decidedBy?: string | null;
      decidedAt?: Date | null;
      reason?: string | null;
      lapseReason?: string | null;
      fundedAt?: Date | null;
      releaseHeldAt?: Date | null;
      releasedAt?: Date | null;
      spentCents?: number | null;
      receiptNote?: string | null;
      completedAt?: Date | null;
      receiptRemindedAt?: Date | null;
      refundedAt?: Date | null;
    }>;
    const cost = (row: Row = {}) => sql`
      insert into costs
        (id, project_id, task_id, proposed_by, purpose, total_cents, currency, deadline, buyer_id,
         receipt_required, version, version_by, status, decided_by, decided_at, reason,
         lapse_reason, funded_at, release_held_at, released_at, spent_cents, receipt_note,
         completed_at, receipt_reminded_at, refunded_at, created_at, updated_at)
      values (${randomUUID()}, ${projectId}, null, ${ada}, 'Studio rental', 30000, 'usd',
              ${later}, ${ada}, true, 1, ${ada}, ${row.status ?? 'open'}, ${row.decidedBy ?? null},
              ${row.decidedAt ?? null}, ${row.reason ?? null}, ${row.lapseReason ?? null},
              ${row.fundedAt ?? null}, ${row.releaseHeldAt ?? null}, ${row.releasedAt ?? null},
              ${row.spentCents ?? null}, ${row.receiptNote ?? null}, ${row.completedAt ?? null},
              ${row.receiptRemindedAt ?? null}, ${row.refundedAt ?? null}, ${at}, ${later})`;
    const decided = { decidedBy: grace, decidedAt: later };
    const funded = { ...decided, status: 'funded', fundedAt: later };
    const released = { ...funded, status: 'released', releasedAt: later };
    const completed = { ...released, status: 'completed', completedAt: later, spentCents: 100 };
    const lapsed = { decidedAt: later, lapseReason: 'buyer_not_ready', fundedAt: later };

    for (const broken of [
      // Released once, after it was funded, and held only once funded,
      { ...funded, status: 'released' },
      { ...funded, releasedAt: later },
      { ...decided, status: 'approved', releaseHeldAt: later },
      { ...decided, status: 'approved', receiptRemindedAt: later },
      // completed with what was spent, and a note of 1 to 1,000 characters if any,
      { ...released, status: 'completed' },
      { ...released, completedAt: later, spentCents: 100 },
      { ...completed, spentCents: null },
      { ...completed, spentCents: -1 },
      { ...completed, receiptNote: '' },
      { ...completed, receiptNote: 'x'.repeat(1_001) },
      // and refunded once, when Troupe gave everything back.
      { ...lapsed, status: 'refunded' },
      { ...lapsed, status: 'cancelled', refundedAt: later },
      { ...lapsed, status: 'refunding', lapseReason: 'bored' },
      { ...decided, status: 'refunding' },
    ]) {
      expect(await refused(cost(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const fine of [
      funded,
      { ...funded, releaseHeldAt: later },
      { ...released, releaseHeldAt: later, receiptRemindedAt: later },
      completed,
      { ...completed, spentCents: 0, receiptNote: 'x'.repeat(1_000) },
      { ...lapsed, status: 'refunding', releaseHeldAt: later },
      { ...lapsed, status: 'refunded', refundedAt: later },
      { decidedAt: later, lapseReason: 'deadline_passed', status: 'refunding' },
      { ...decided, status: 'refunding', reason: 'We can borrow one.', fundedAt: later },
    ]) {
      expect(await refused(cost(fine)), JSON.stringify(fine)).toBeUndefined();
    }
  });

  it('keeps who changed a cost by hand, or which rule did, and goes with it (#44)', async () => {
    const { costs, unitOfWork, ada, grace, projectId } = await project();
    const kept = proposed(projectId, ada, grace);
    await unitOfWork.run(() => costs.insert(kept));
    const change = ({
      version = 1,
      actorId = ada,
      via = 'web',
      rule = null,
      to = 'open',
    }: Readonly<{
      version?: number;
      actorId?: string | null;
      via?: string | null;
      rule?: string | null;
      to?: string;
    }> = {}) => sql`
      insert into cost_changes (id, cost_id, from_status, to_status, version, actor_id, via, rule,
                                details, at)
      values (${randomUUID()}, ${kept.id}, null, ${to}, ${version}, ${actorId}, ${via}, ${rule},
              '{}'::jsonb, ${at})`;
    for (const broken of [
      { to: 'paused' },
      { version: 0 },
      { actorId: null },
      { via: null },
      { via: 'email' },
      { rule: 'released' },
      { actorId: null, via: null },
      { actorId: null, via: null, rule: 'bored' },
    ]) {
      expect(await refused(change(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const fine of [
      {},
      { via: 'claude_code' },
      { actorId: null, via: null, rule: 'released', to: 'released' },
      { actorId: null, via: null, rule: 'deadline_passed', to: 'cancelled' },
    ]) {
      expect(await refused(change(fine)), JSON.stringify(fine)).toBeUndefined();
    }
    expect(await cascadesWithoutIndex(testDatabase.database, ['cost_changes'])).toEqual([]);

    await testDatabase.database.db.execute(sql`delete from costs where id = ${kept.id}`);
    expect(await count('cost_changes')).toBe(0);
  });

  it("keeps every version's approvals, as the record of who approved what", async () => {
    const { costs, unitOfWork, ada, grace, projectId } = await project();
    const cost = proposed(projectId, ada, grace);
    await unitOfWork.run(() => costs.insert(cost));
    const countered: Cost = {
      ...cost,
      totalCents: 20_000,
      shares: [
        { userId: ada, amountCents: 10_000 },
        { userId: grace, amountCents: 10_000 },
      ],
      version: 2,
      versionBy: grace,
      approvals: [{ userId: grace, at: later }],
      updatedAt: later,
    };
    await unitOfWork.run(() => costs.update(countered));
    expect((await costs.get(projectId, cost.id))?.approvals).toEqual([
      { userId: grace, at: later },
    ]);
    const { rows } = await testDatabase.database.db.execute<{ version: number; user_id: string }>(
      sql`select version, user_id from cost_approvals order by version`,
    );
    expect(rows).toEqual([
      { version: 1, user_id: ada },
      { version: 2, user_id: grace },
    ]);
  });

  it("loses a receipt's file once it is deleted, keeping what was spent (#44)", async () => {
    const { costs, unitOfWork, ada, grace, projectId } = await project();
    const assetId = randomUUID();
    await testDatabase.database.db.execute(sql`
      insert into assets (id, project_id, kind, status, title, file_name, media_type, size,
                          storage_key, added_by, via, created_at, added_at)
      values (${assetId}, ${projectId}, 'file', 'ready', 'Receipt', 'receipt.png', 'image/png', 10,
              ${randomUUID()}, ${ada}, 'web', now(), now())`);
    const receipt = { assetId, spentCents: 29_000, note: null, at: later };
    const completed: Cost = {
      ...proposed(projectId, ada, grace),
      status: 'completed',
      decidedBy: grace,
      decidedAt: later,
      fundedAt: later,
      releasedAt: later,
      receipt,
      updatedAt: later,
    };
    await unitOfWork.run(() => costs.insert(completed));
    expect(await costs.get(projectId, completed.id)).toEqual(completed);

    await testDatabase.database.db.execute(sql`delete from assets where id = ${assetId}`);
    expect(await costs.get(projectId, completed.id)).toEqual({
      ...completed,
      receipt: { ...receipt, assetId: null },
    });
  });

  it('goes with its project, its shares, approvals and history too', async () => {
    const { costs, changes, unitOfWork, ada, grace, projectId } = await project();
    const cost = proposed(projectId, ada, grace);
    await unitOfWork.run(async () => {
      await costs.insert(cost);
      await changes.insert({
        id: randomUUID(),
        costId: cost.id,
        from: null,
        to: 'open',
        version: 1,
        by: { userId: ada, via: 'web' },
        rule: null,
        details: { totalCents: cost.totalCents },
        at,
      });
    });
    expect(await count('cost_shares')).toBe(2);
    expect(await count('cost_approvals')).toBe(1);
    expect(await count('cost_changes')).toBe(1);

    await testDatabase.database.db.execute(sql`delete from projects where id = ${projectId}`);
    for (const table of ['costs', 'cost_shares', 'cost_approvals', 'cost_changes']) {
      expect(await count(table), table).toBe(0);
    }
  });
});
