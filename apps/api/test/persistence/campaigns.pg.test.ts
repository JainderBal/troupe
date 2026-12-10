import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresCampaignRepository } from '../../src/infra/db/campaign-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresIncomeRepository } from '../../src/infra/db/ledger-repository.js';
import { PostgresPledgeRepository } from '../../src/infra/db/pledge-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { campaignContract } from './campaigns.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    campaigns: new PostgresCampaignRepository(unitOfWork),
    pledges: new PostgresPledgeRepository(unitOfWork),
    unitOfWork,
    income: new PostgresIncomeRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

campaignContract('postgres', harness);

describe('campaigns and pledges in Postgres', () => {
  const at = new Date('2026-12-10T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Ada, alone, and an active project of hers. */
  async function project(): Promise<{ owner: string; projectId: string }> {
    const { users, projects, unitOfWork } = await harness();
    const owner = randomUUID();
    await users.provision({
      id: owner,
      clerkUserId: `user_${owner}`,
      email: null,
      emailVerified: false,
      displayName: 'Ada',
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
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
        version: 1,
      }),
    );
    return { owner, projectId };
  }

  it('refuse a campaign or a reward outside the rules', async () => {
    const { owner, projectId } = await project();
    const campaign = ({
      id = randomUUID(),
      status = 'draft',
      goalCents = 500_000,
      sourceKey = null as string | null,
      currency = null as string | null,
      launched = false,
      version = 1,
      updatedAt = at,
    } = {}) => sql`
      insert into campaigns
        (id, project_id, status, goal_cents, deadline, source_key, currency, launched_at,
         launched_by, version, created_by, created_at, updated_at)
      values (${id}, ${projectId}, ${status}, ${goalCents}, ${at}, ${sourceKey}, ${currency},
              ${launched ? at : null}, ${launched ? owner : null}, ${version}, ${owner}, ${at},
              ${updatedAt})`;

    for (const broken of [
      { status: 'paused' },
      { goalCents: 99 },
      { goalCents: 100_000_001 },
      { sourceKey: '' },
      // A draft has launched nothing,
      { currency: 'usd' },
      { launched: true },
      // and a live campaign keeps its currency and its source.
      { status: 'live' },
      { status: 'live', launched: true, sourceKey: 'backing' },
      { status: 'live', launched: true, currency: 'usd' },
      { status: 'live', launched: true, sourceKey: 'backing', currency: 'btc' },
      { version: 0 },
      { updatedAt: new Date(at.getTime() - 1) },
    ]) {
      expect(await refused(campaign(broken)), JSON.stringify(broken)).toBe('23514');
    }
    const campaignId = randomUUID();
    expect(await refused(campaign({ id: campaignId }))).toBeUndefined();
    // One campaign per project.
    expect(
      await refused(
        campaign({ status: 'live', launched: true, sourceKey: 'backing', currency: 'usd' }),
      ),
    ).toBe('23505');

    const reward = ({
      position = 0,
      title = 'Your name in the credits',
      description = null as string | null,
      minimumCents = 2_500,
      limit = null as number | null,
    } = {}) => sql`
      insert into campaign_rewards
        (id, campaign_id, position, title, description, minimum_cents, backer_limit)
      values (${randomUUID()}, ${campaignId}, ${position}, ${title}, ${description},
              ${minimumCents}, ${limit})`;
    for (const broken of [
      { position: -1 },
      { position: 10 },
      { title: '' },
      { title: 'x'.repeat(81) },
      { description: '' },
      { description: 'x'.repeat(1_001) },
      { minimumCents: 99 },
      { minimumCents: 1_000_001 },
      { limit: 0 },
      { limit: 100_001 },
    ]) {
      expect(await refused(reward(broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(reward({ limit: 100 }))).toBeUndefined();
    // One reward in each place.
    expect(await refused(reward({ title: 'Signed poster' }))).toBe('23505');

    expect(
      await cascadesWithoutIndex(testDatabase.database, [
        'campaigns',
        'campaign_rewards',
        'pledges',
      ]),
    ).toEqual([]);
  });

  it('refuse a pledge outside the rules, and keep the campaign it is for', async () => {
    const { owner, projectId } = await project();
    const campaignId = randomUUID();
    await testDatabase.database.db.execute(sql`
      insert into campaigns
        (id, project_id, status, goal_cents, deadline, source_key, currency, launched_at,
         launched_by, version, created_by, created_at, updated_at)
      values (${campaignId}, ${projectId}, 'live', 500000, ${at}, 'backing', 'usd', ${at},
              ${owner}, 2, ${owner}, ${at}, ${at})`);
    let n = 0;
    const pledge = ({
      amountCents = 2_500,
      email = 'backer@example.com',
      refCode = null as string | null,
      status = 'pending',
      customer = null as string | null,
      checkout = null as string | null,
      saved = false,
      setupIntent = null as string | null,
      paymentMethod = null as string | null,
      hash = null as string | null,
      cancelledAt = null as Date | null,
      updatedAt = at,
    } = {}) => {
      n += 1;
      const k = String(n);
      return sql`
        insert into pledges
          (id, campaign_id, reward_id, amount_cents, email, ref_code, status, stripe_customer_id,
           checkout_session_id, checkout_expires_at, setup_intent_id, payment_method_id,
           link_token_hash, created_at, updated_at, activated_at, cancelled_at)
        values (${randomUUID()}, ${campaignId}, null, ${amountCents}, ${email}, ${refCode},
                ${status}, ${customer ?? `cus_test${k}`}, ${checkout ?? `cs_test${k}`}, ${at},
                ${setupIntent ?? (saved ? `seti_test${k}` : null)},
                ${paymentMethod ?? (saved ? `pm_test${k}` : null)},
                ${hash ?? (saved ? k.padStart(64, '0') : null)}, ${at}, ${updatedAt},
                ${saved ? at : null}, ${cancelledAt})`;
    };

    for (const broken of [
      { amountCents: 99 },
      { amountCents: 1_000_001 },
      { email: 'a@' },
      { refCode: 'ada22222' },
      { refCode: 'ADA2222' },
      { refCode: 'ADAI2222' },
      { status: 'refunded' },
      { customer: 'acct_test1' },
      { checkout: 'pi_test1' },
      { saved: true, setupIntent: 'pi_test1' },
      { saved: true, paymentMethod: 'card_test1' },
      { saved: true, hash: 'A'.repeat(64) },
      // An active pledge has its card and its link, as has a cancelled one, which says when.
      { status: 'active' },
      { status: 'cancelled', cancelledAt: at },
      { status: 'cancelled', saved: true },
      { status: 'active', saved: true, cancelledAt: at },
      { updatedAt: new Date(at.getTime() - 1) },
    ]) {
      expect(await refused(pledge(broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(pledge({ refCode: 'ADA22222' }))).toBeUndefined();
    expect(await refused(pledge({ status: 'expired' }))).toBeUndefined();
    expect(
      await refused(pledge({ status: 'cancelled', saved: true, cancelledAt: at })),
    ).toBeUndefined();
    // One pledge per Checkout, and per link.
    expect(await refused(pledge({ checkout: 'cs_testTaken' }))).toBeUndefined();
    expect(await refused(pledge({ checkout: 'cs_testTaken' }))).toBe('23505');
    expect(
      await refused(pledge({ status: 'active', saved: true, hash: 'c'.repeat(64) })),
    ).toBeUndefined();
    expect(await refused(pledge({ status: 'active', saved: true, hash: 'c'.repeat(64) }))).toBe(
      '23505',
    );
    // A campaign with pledges stays: they are what backers are charged by.
    expect(await refused(sql`delete from campaigns where id = ${campaignId}`)).toBe('23503');
  });
});
