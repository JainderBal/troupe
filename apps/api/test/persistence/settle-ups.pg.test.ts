import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresAgreementRepository } from '../../src/infra/db/agreement-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresSettleUpRepository } from '../../src/infra/db/settle-up-repository.js';
import { PostgresTermsRepository } from '../../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { settleUpContract } from './settle-ups.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    settleUps: new PostgresSettleUpRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
    terms: new PostgresTermsRepository(unitOfWork),
    agreements: new PostgresAgreementRepository(unitOfWork),
  };
}

settleUpContract('postgres', harness);

describe('settle-ups in Postgres', () => {
  const at = new Date('2027-03-02T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Grace, alone, and a done project of hers. */
  async function project(): Promise<{ grace: string; projectId: string }> {
    const { users, projects, unitOfWork } = await harness();
    const grace = randomUUID();
    await users.provision({
      id: grace,
      clerkUserId: `user_${grace}`,
      email: null,
      emailVerified: false,
      displayName: 'Grace',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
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
        status: 'done',
        activatedAt: at,
        completedAt: at,
        cancelledAt: null,
        createdBy: grace,
        createdAt: at,
        updatedAt: at,
        version: 1,
      }),
    );
    return { grace, projectId };
  }

  interface Row {
    readonly status?: string;
    readonly sourceKey?: string;
    readonly month?: string;
    readonly amountCents?: number;
    readonly currency?: string;
    readonly links?: readonly string[];
    readonly assetIds?: readonly string[];
    readonly note?: string | null;
    readonly payAttempts?: number;
    readonly checkoutSessionId?: string | null;
    /** Whether the Checkout has an end; with a session by default. */
    readonly checkoutEnds?: boolean;
    readonly paymentIntentId?: string | null;
    readonly paid?: boolean;
    readonly cancelled?: boolean;
  }

  function insert(projectId: string, grace: string, row: Row = {}): SQL {
    const session = row.checkoutSessionId ?? null;
    const ends = row.checkoutEnds ?? session !== null;
    const links = sql`array[${sql.join(
      (row.links ?? []).map((link) => sql`${link}`),
      sql`, `,
    )}]::text[]`;
    const assetIds = sql`array[${sql.join(
      (row.assetIds ?? []).map((assetId) => sql`${assetId}`),
      sql`, `,
    )}]::uuid[]`;
    return sql`
      insert into settle_ups
        (id, project_id, source_key, month, amount_cents, currency, links, asset_ids, note,
         status, declared_by, declared_at, pay_attempts, checkout_session_id,
         checkout_expires_at, payment_intent_id, paid_at, cancelled_at, updated_at)
      values (${randomUUID()}, ${projectId}, ${row.sourceKey ?? 'adsense'},
              ${row.month ?? '2027-02'}, ${row.amountCents ?? 41_250}, ${row.currency ?? 'eur'},
              ${links}, ${assetIds}, ${row.note ?? null}, ${row.status ?? 'declared'}, ${grace},
              ${at}, ${row.payAttempts ?? 0}, ${session}, ${ends ? at : null},
              ${row.paymentIntentId ?? null}, ${row.paid ? at : null},
              ${row.cancelled ? at : null}, ${at})`;
  }

  it('refuse a settle-up outside the rules, and go with their project', async () => {
    const { grace, projectId } = await project();
    const settled: Row = { status: 'paid', paid: true, paymentIntentId: 'pi_test_a' };
    const links = (count: number) =>
      Array.from({ length: count }, (_, index) => `https://example.com/${String(index)}`);
    const files = (count: number) => Array.from({ length: count }, () => randomUUID());

    let month = 0;
    // Each kept row takes a month of its own: one may wait to be paid in at a time.
    const nextMonth = () => `2026-${String((month += 1)).padStart(2, '0')}`;
    for (const broken of [
      { status: 'refunded' },
      { sourceKey: '' },
      { sourceKey: 'x'.repeat(65) },
      { month: '2027-13' },
      { month: '2027-3' },
      { month: '2027-03-01' },
      { amountCents: 99 },
      { amountCents: -100 },
      { amountCents: 10_000_001 },
      { currency: 'btc' },
      { links: links(6) },
      { assetIds: files(6) },
      { note: '' },
      { note: 'x'.repeat(2_001) },
      { payAttempts: -1 },
      // A Checkout has an end, and Stripe's ids look like Stripe's;
      { checkoutSessionId: 'cs_test_a', checkoutEnds: false },
      { checkoutEnds: true },
      { checkoutSessionId: 'session-1' },
      { ...settled, paymentIntentId: 'ch_test_a' },
      // paid exactly when it has a time paid, by a payment unless nothing was declared;
      { status: 'paid' },
      { paid: true },
      { ...settled, paymentIntentId: null },
      { paymentIntentId: 'pi_test_a' },
      // cancelled exactly when it has a time cancelled;
      { status: 'cancelled' },
      { cancelled: true },
      { ...settled, cancelled: true },
      // and nothing declared is paid at once, with no Checkout and no payment.
      { amountCents: 0 },
      { amountCents: 0, status: 'paid', paid: true, paymentIntentId: 'pi_test_a' },
      { amountCents: 0, status: 'paid', paid: true, checkoutSessionId: 'cs_test_a' },
    ] satisfies Row[]) {
      expect(await refused(insert(projectId, grace, broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const kept of [
      {},
      { links: links(5), assetIds: files(5), note: 'x'.repeat(2_000) },
      { amountCents: 100, currency: 'cad', payAttempts: 2, checkoutSessionId: 'cs_test_a' },
      { amountCents: 10_000_000 },
      { ...settled, checkoutSessionId: 'cs_test_a', payAttempts: 1 },
      { amountCents: 0, status: 'paid', paid: true },
      { status: 'cancelled', cancelled: true, checkoutSessionId: 'cs_test_b', payAttempts: 1 },
    ] satisfies Row[]) {
      const row = { ...kept, month: nextMonth() };
      expect(await refused(insert(projectId, grace, row)), JSON.stringify(row)).toBeUndefined();
    }

    // One declaration of a source's month waits to be paid in at a time.
    expect(await refused(insert(projectId, grace, { month: '2027-01' }))).toBeUndefined();
    expect(await refused(insert(projectId, grace, { month: '2027-01' }))).toBe('23505');
    expect(
      await refused(insert(projectId, grace, { month: '2027-01', ...settled })),
    ).toBeUndefined();

    const { db } = testDatabase.database;
    await db.execute(sql`
      insert into settle_up_reminders (project_id, source_key, month, user_id, reminded_at)
      values (${projectId}, 'adsense', '2027-02', ${grace}, ${at})`);
    await db.execute(sql`delete from projects where id = ${projectId}`);
    const left = await db.execute(sql`
      select (select count(*)::int from settle_ups) as settle_ups,
             (select count(*)::int from settle_up_reminders) as reminders`);
    expect(left.rows).toEqual([{ settle_ups: 0, reminders: 0 }]);
    expect(
      await cascadesWithoutIndex(testDatabase.database, ['settle_ups', 'settle_up_reminders']),
    ).toEqual([]);
  });
});
