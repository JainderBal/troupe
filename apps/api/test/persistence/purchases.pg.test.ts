import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresOfferRepository } from '../../src/infra/db/offer-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresPurchaseRepository } from '../../src/infra/db/purchase-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { purchaseContract } from './purchases.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    purchases: new PostgresPurchaseRepository(unitOfWork),
    unitOfWork,
    offers: new PostgresOfferRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

purchaseContract('postgres', harness);

describe('purchases in Postgres', () => {
  const at = new Date('2026-12-10T10:00:00.000Z');
  const later = new Date('2026-12-10T10:10:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Maya, alone, and an offer on sale in a project of hers. */
  async function offer(): Promise<{ projectId: string; offerId: string }> {
    const { users, projects, offers, unitOfWork } = await harness();
    const owner = randomUUID();
    await users.provision({
      id: owner,
      clerkUserId: `user_${owner}`,
      email: null,
      emailVerified: false,
      displayName: 'Maya',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    const projectId = randomUUID();
    const offerId = randomUUID();
    await unitOfWork.run(async () => {
      await projects.insert({
        id: projectId,
        title: 'Six Kitchens, One Night',
        description: 'A dinner cooked by six chefs.',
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
      });
      await offers.insert({
        id: offerId,
        projectId,
        status: 'active',
        title: 'A seat at the table',
        description: null,
        priceCents: 4_900,
        thankYouUrl: null,
        sourceKey: 'sales',
        limit: 40,
        currency: 'cad',
        activatedAt: at,
        archivedAt: null,
        stripeProductId: null,
        stripePriceId: null,
        stripePriceCents: null,
        syncedVersion: null,
        version: 2,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
      });
    });
    return { projectId, offerId };
  }

  it('refuse a purchase outside the rules, and go with their project', async () => {
    const { projectId, offerId } = await offer();
    interface Row {
      readonly status?: string;
      readonly quantity?: number;
      readonly checkoutSessionId?: string | null;
      readonly paidAt?: Date | null;
      readonly updatedAt?: Date;
    }
    const purchase = (row: Row = {}) => sql`
      insert into purchases
        (id, project_id, offer_id, quantity, status, checkout_session_id, expires_at, paid_at,
         created_at, updated_at)
      values (${randomUUID()}, ${projectId}, ${offerId}, ${row.quantity ?? 1},
              ${row.status ?? 'open'}, ${row.checkoutSessionId ?? null}, ${later},
              ${row.paidAt ?? null}, ${at}, ${row.updatedAt ?? at})`;
    const sold: Row = { status: 'paid', checkoutSessionId: 'cs_test_a1', paidAt: later };

    for (const broken of [
      { status: 'refunded' },
      { quantity: 0 },
      { quantity: 11 },
      { checkoutSessionId: '' },
      { checkoutSessionId: 'cs-test-a1' },
      { checkoutSessionId: 'pi_test_a1' },
      // A purchase is paid through its Checkout, and paid exactly when it says when.
      { ...sold, paidAt: null },
      { ...sold, checkoutSessionId: null },
      { paidAt: later },
      { status: 'expired', paidAt: later },
      { updatedAt: new Date(at.getTime() - 1) },
    ] satisfies Row[]) {
      expect(await refused(purchase(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const kept of [
      {},
      { quantity: 10, checkoutSessionId: 'cs_test_a1' },
      sold,
      { status: 'expired' },
      { status: 'expired', checkoutSessionId: 'cs_test_a2' },
    ] satisfies Row[]) {
      expect(await refused(purchase(kept)), JSON.stringify(kept)).toBeUndefined();
    }

    const { db } = testDatabase.database;
    await db.execute(sql`delete from projects where id = ${projectId}`);
    expect((await db.execute(sql`select count(*)::int as n from purchases`)).rows).toEqual([
      { n: 0 },
    ]);
    expect(await cascadesWithoutIndex(testDatabase.database, ['purchases'])).toEqual([]);
  });
});
