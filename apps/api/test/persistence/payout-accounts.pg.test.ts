import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresPayoutAccountRepository } from '../../src/infra/db/payout-account-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { payoutAccountContract } from './payout-accounts.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    payoutAccounts: new PostgresPayoutAccountRepository(unitOfWork),
    unitOfWork,
    users: new PostgresUserRepository(unitOfWork),
  };
}

payoutAccountContract('postgres', harness);

describe('payout accounts in Postgres', () => {
  const at = new Date('2026-12-10T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  async function person(): Promise<string> {
    const { db } = testDatabase.database;
    const users = new PostgresUserRepository(new PostgresUnitOfWork(db, silentLogger));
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
    return userId;
  }

  it('refuse accounts outside the rules', async () => {
    await testDatabase.database.db.execute('truncate users cascade');
    const ada = await person();
    let n = 0;
    const account = ({
      userId = ada,
      stripeAccountId = null as string | null,
      country = 'CA',
      status = 'onboarding',
      transfersActive = false,
      updatedAt = at,
    } = {}) => {
      n += 1;
      return sql`
        insert into payout_accounts
          (user_id, stripe_account_id, country, status, transfers_active, payouts_enabled,
           details_submitted, requirements_due, disabled_reason, created_at, updated_at)
        values (${userId}, ${stripeAccountId ?? `acct_test${String(n)}`}, ${country}, ${status},
                ${transfersActive}, false, false, ${'{external_account}'}::text[], null, ${at},
                ${updatedAt})`;
    };

    for (const broken of [
      { stripeAccountId: 'cus_test1' },
      { stripeAccountId: 'acct_test_1' },
      { country: 'ca' },
      { country: 'CAN' },
      { status: 'pending' },
      // Enabled only while transfers to it are active.
      { status: 'enabled' },
      { updatedAt: new Date(at.getTime() - 1) },
    ]) {
      expect(await refused(account(broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(account({ stripeAccountId: 'acct_testAda' }))).toBeUndefined();
    // One account per person, and one person per account.
    expect(await refused(account())).toBe('23505');
    expect(
      await refused(account({ userId: await person(), stripeAccountId: 'acct_testAda' })),
    ).toBe('23505');
    expect(
      await refused(account({ userId: await person(), status: 'enabled', transfersActive: true })),
    ).toBeUndefined();
    // People are anonymized, never deleted: their account keeps them.
    expect(await refused(sql`delete from users where id = ${ada}`)).toBe('23503');

    expect(await cascadesWithoutIndex(testDatabase.database, ['payout_accounts'])).toEqual([]);
  });
});
