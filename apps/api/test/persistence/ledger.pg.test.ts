import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import {
  PostgresIncomeRepository,
  PostgresLedgerRepository,
  PostgresReconciliationRepository,
} from '../../src/infra/db/ledger-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { ledgerContract } from './ledger.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    income: new PostgresIncomeRepository(unitOfWork),
    ledger: new PostgresLedgerRepository(unitOfWork),
    reconciliations: new PostgresReconciliationRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

ledgerContract('postgres', harness);

describe('the ledger in Postgres', () => {
  const at = new Date('2026-12-09T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** A project of Ada's, and a $25 sale into it with its two entries. */
  async function sale() {
    const { users } = await harness();
    const userId = randomUUID();
    await users.provision({
      id: userId,
      clerkUserId: `user_${userId}`,
      email: null,
      emailVerified: false,
      displayName: 'Ada',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    const [projectId, incomeId] = [randomUUID(), randomUUID()];
    const { db } = testDatabase.database;
    await db.execute(sql`
      insert into projects
        (id, title, timezone, status, created_by, created_at, updated_at, activated_at)
      values (${projectId}, 'Spring launch', 'UTC', 'active', ${userId}, ${at}, ${at}, ${at})`);
    await db.execute(sql`
      insert into income
        (id, project_id, kind, source_key, payment_intent_id, charge_id, amount_cents, currency,
         balance_transaction_id, gross_cents, fee_cents, net_cents, settled_currency,
         refunded_cents, status, paid_at, recorded_at, updated_at)
      values (${incomeId}, ${projectId}, 'sale', 'own_channels', 'pi_test_1', 'ch_test_1', 2500,
              'usd', 'txn_test_1', 2500, 103, 2397, 'usd', 0, 'recorded', ${at}, ${at}, ${at})`);
    await db.execute(sql`
      insert into ledger_entries
        (id, project_id, kind, cents, currency, income_id, balance_transaction_id, occurred_at,
         recorded_at)
      values (${randomUUID()}, ${projectId}, 'income', 2500, 'usd', ${incomeId}, 'txn_test_1',
              ${at}, ${at}),
             (${randomUUID()}, ${projectId}, 'fee', -103, 'usd', ${incomeId}, 'txn_test_1',
              ${at}, ${at})`);
    return { userId, projectId, incomeId };
  }

  it('never changes or deletes an entry: a correction is a new one', async () => {
    const { projectId } = await sale();

    expect(await refused(sql`update ledger_entries set cents = 1 where kind = 'fee'`)).toBe(
      '23001',
    );
    expect(await refused(sql`delete from ledger_entries where kind = 'fee'`)).toBe('23001');
    // The project's money keeps it, and the income it records.
    expect(await refused(sql`delete from projects where id = ${projectId}`)).toBe('23503');
    expect(await refused(sql`delete from income where project_id = ${projectId}`)).toBe('23503');
  });

  it('refuse income outside the rules', async () => {
    const { projectId } = await sale();
    let n = 1;
    interface IncomeColumns {
      readonly kind: string;
      readonly sourceKey: string;
      readonly refCode: string | null;
      readonly paymentIntentId: string | null;
      readonly chargeId: string | null;
      readonly amount: number;
      readonly currency: string;
      readonly transaction: string | null;
      readonly gross: number | null;
      readonly fee: number | null;
      readonly net: number | null;
      readonly settled: string | null;
      readonly refunded: number;
      readonly disputeStatus: string | null;
      readonly status: string;
      readonly agreementVersion: number | null;
      readonly payerEmail: string | null;
      readonly payerCountry: string | null;
    }
    const income = ({
      kind = 'sale',
      sourceKey = 'own_channels',
      refCode = null,
      paymentIntentId = null,
      chargeId = null,
      amount = 2500,
      currency = 'usd',
      transaction = 'txn_test_9',
      gross = 2500,
      fee = 103,
      net = 2397,
      settled = 'usd',
      refunded = 0,
      disputeStatus = null,
      status = 'recorded',
      agreementVersion = null,
      payerEmail = null,
      payerCountry = null,
    }: Partial<IncomeColumns> = {}) => {
      n += 1;
      return sql`
        insert into income
          (id, project_id, kind, source_key, ref_code, payment_intent_id, charge_id,
           amount_cents, currency, balance_transaction_id, gross_cents, fee_cents, net_cents,
           settled_currency, refunded_cents, dispute_status, status, agreement_version,
           payer_email, payer_country, paid_at, recorded_at, updated_at)
        values (${randomUUID()}, ${projectId}, ${kind}, ${sourceKey}, ${refCode},
                ${paymentIntentId ?? `pi_test_${String(n)}`}, ${chargeId ?? `ch_test_${String(n)}`},
                ${amount}, ${currency}, ${transaction}, ${gross}, ${fee}, ${net}, ${settled},
                ${refunded}, ${disputeStatus}, ${status}, ${agreementVersion}, ${payerEmail},
                ${payerCountry}, ${at}, ${at}, ${at})`;
    };
    const pending = { transaction: null, gross: null, fee: null, net: null, settled: null };

    for (const broken of [
      { kind: 'tip' },
      { sourceKey: '' },
      { refCode: 'ILOVEYOU' },
      { paymentIntentId: 'cs_test_1' },
      { chargeId: 'pi_test_1' },
      { currency: 'jpy' },
      { amount: 0 },
      { refunded: -1 },
      { refunded: 2501 },
      // Settled says how, and only income pending its fee isn't.
      { status: 'pending_fee' },
      { ...pending },
      { ...pending, status: 'pending_fee', gross: 2500 },
      { transaction: 'ch_test_1' },
      { net: 2500 },
      { settled: 'jpy' },
      { disputeStatus: '' },
      { agreementVersion: 0 },
      { payerEmail: 'a' },
      { payerCountry: 'ca' },
      { status: 'settled' },
    ]) {
      expect(await refused(income(broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(income({ paymentIntentId: 'pi_test_1' }))).toBe('23505');
    expect(await refused(income({ chargeId: 'ch_test_1' }))).toBe('23505');
    expect(
      await refused(
        income({
          ...pending,
          status: 'pending_fee',
          refCode: '7K2M9QXA',
          chargeId: 'py_test_1',
          payerEmail: 'backer@example.com',
          payerCountry: 'CA',
          agreementVersion: 2,
        }),
      ),
    ).toBeUndefined();
  });

  it('refuse entries and reconciliations outside the rules', async () => {
    const { userId, projectId, incomeId } = await sale();
    const entry = ({
      kind = 'refund',
      cents = -1000,
      currency = 'usd',
      transaction = 'txn_test_2',
    }: {
      readonly kind?: string;
      readonly cents?: number;
      readonly currency?: string;
      readonly transaction?: string | null;
    } = {}) => sql`
      insert into ledger_entries
        (id, project_id, kind, cents, currency, income_id, balance_transaction_id, occurred_at,
         recorded_at)
      values (${randomUUID()}, ${projectId}, ${kind}, ${cents}, ${currency}, ${incomeId},
              ${transaction}, ${at}, ${at})`;

    expect(await refused(entry({ kind: 'payout' }))).toBe('23514');
    expect(await refused(entry({ cents: 0 }))).toBe('23514');
    expect(await refused(entry({ currency: 'jpy' }))).toBe('23514');
    expect(await refused(entry({ transaction: 're_test_1' }))).toBe('23514');
    // One of each kind per balance transaction.
    expect(await refused(entry({ kind: 'fee', transaction: 'txn_test_1' }))).toBe('23505');
    expect(await refused(entry())).toBeUndefined();

    const reconciliation = ({
      start = new Date(at.getTime() - 60_000),
      checked = 2,
      recorded = 1,
      mismatches = '[]',
    } = {}) => sql`
      insert into reconciliations
        (id, project_id, requested_by, window_start, window_end, checked, recorded, mismatches,
         created_at)
      values (${randomUUID()}, ${projectId}, ${userId}, ${start}, ${at}, ${checked}, ${recorded},
              ${mismatches}::jsonb, ${at})`;
    const tooMany = JSON.stringify(Array.from({ length: 101 }, () => ({})));

    expect(await refused(reconciliation({ start: at }))).toBe('23514');
    expect(await refused(reconciliation({ recorded: -1 }))).toBe('23514');
    expect(await refused(reconciliation({ recorded: 3 }))).toBe('23514');
    expect(await refused(reconciliation({ mismatches: '{}' }))).toBe('23514');
    expect(await refused(reconciliation({ mismatches: tooMany }))).toBe('23514');
    expect(await refused(reconciliation())).toBeUndefined();

    expect(
      await cascadesWithoutIndex(testDatabase.database, [
        'income',
        'ledger_entries',
        'reconciliations',
      ]),
    ).toEqual([]);
  });
});
