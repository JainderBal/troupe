import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresOfferRepository } from '../../src/infra/db/offer-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { offerContract } from './offers.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    offers: new PostgresOfferRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

offerContract('postgres', harness);

describe('offers in Postgres', () => {
  const at = new Date('2026-12-10T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Ada, alone, and a done project of hers. */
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
        status: 'done',
        activatedAt: at,
        completedAt: at,
        cancelledAt: null,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
        version: 1,
      }),
    );
    return { owner, projectId };
  }

  it('refuse an offer outside the rules, and go with their project', async () => {
    const { owner, projectId } = await project();
    interface Row {
      readonly id?: string;
      readonly status?: string;
      readonly title?: string;
      readonly description?: string | null;
      readonly priceCents?: number;
      readonly thankYouUrl?: string | null;
      readonly sourceKey?: string | null;
      readonly saleLimit?: number | null;
      readonly currency?: string | null;
      readonly activated?: boolean;
      readonly archived?: boolean;
      /** What Stripe has for it, made for version 1; each field can be set apart. */
      readonly synced?: boolean;
      readonly productId?: string | null;
      readonly priceId?: string | null;
      readonly stripePriceCents?: number | null;
      readonly syncedVersion?: number | null;
      readonly version?: number;
      readonly updatedAt?: Date;
    }
    const offer = (row: Row = {}) => {
      const id = row.id ?? randomUUID();
      const synced = row.synced ?? false;
      const stripe = {
        productId: synced ? `troupe_offer_${id}` : null,
        priceId: synced ? 'price_test_1' : null,
        stripePriceCents: synced ? 4_900 : null,
        syncedVersion: synced ? 1 : null,
      };
      const field = <K extends keyof typeof stripe>(key: K) =>
        row[key] === undefined ? stripe[key] : row[key];
      return sql`
        insert into offers
          (id, project_id, status, title, description, price_cents, thank_you_url, source_key,
           sale_limit, currency, activated_at, archived_at, stripe_product_id, stripe_price_id,
           stripe_price_cents, synced_version, version, created_by, created_at, updated_at)
        values (${id}, ${projectId}, ${row.status ?? 'draft'}, ${row.title ?? 'The editing course'},
                ${row.description ?? null}, ${row.priceCents ?? 4_900}, ${row.thankYouUrl ?? null},
                ${row.sourceKey ?? null}, ${row.saleLimit ?? null}, ${row.currency ?? null},
                ${row.activated ? at : null},
                ${row.archived ? at : null}, ${field('productId')}, ${field('priceId')},
                ${field('stripePriceCents')}, ${field('syncedVersion')}, ${row.version ?? 1},
                ${owner}, ${at}, ${row.updatedAt ?? at})`;
    };
    const sold: Row = { status: 'active', activated: true, currency: 'usd', sourceKey: 'sales' };

    for (const broken of [
      { status: 'paused' },
      { title: '' },
      { title: 'x'.repeat(121) },
      { description: '' },
      { description: 'x'.repeat(2_001) },
      { priceCents: 99 },
      { priceCents: 1_000_001 },
      { thankYouUrl: 'http://example.com/thanks' },
      { thankYouUrl: `https://example.com/${'x'.repeat(481)}` },
      { sourceKey: '' },
      { sourceKey: 'x'.repeat(65) },
      { saleLimit: 0 },
      { saleLimit: 100_001 },
      // A draft never on sale has no currency, and going on sale takes one and a source;
      { currency: 'usd' },
      { activated: true },
      { ...sold, sourceKey: null },
      { ...sold, currency: 'btc' },
      // an offer on sale went on sale, and only an archived one was taken off the page.
      { status: 'active' },
      { status: 'archived' },
      { archived: true },
      { ...sold, archived: true },
      // Stripe's product and price are made together, the product under Troupe's own id, for
      // a version the offer has had.
      { ...sold, productId: 'troupe_offer_x' },
      { ...sold, synced: true, productId: 'prod_RANDOM1' },
      { ...sold, synced: true, priceId: 'price-1' },
      { ...sold, synced: true, priceId: null },
      { ...sold, synced: true, stripePriceCents: 99 },
      { ...sold, synced: true, syncedVersion: 0 },
      { ...sold, synced: true, syncedVersion: 2 },
      { version: 0 },
      { updatedAt: new Date(at.getTime() - 1) },
    ] satisfies Row[]) {
      expect(await refused(offer(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const kept of [
      {},
      { description: 'Six lessons.', thankYouUrl: 'https://example.com/thanks' },
      { saleLimit: 1 },
      { saleLimit: 100_000 },
      { status: 'archived', archived: true },
      { ...sold, synced: true },
      { ...sold, status: 'archived', archived: true, synced: true, version: 3 },
    ] satisfies Row[]) {
      expect(await refused(offer(kept)), JSON.stringify(kept)).toBeUndefined();
    }

    const { db } = testDatabase.database;
    await db.execute(sql`delete from projects where id = ${projectId}`);
    expect((await db.execute(sql`select count(*)::int as n from offers`)).rows).toEqual([{ n: 0 }]);
    expect(await cascadesWithoutIndex(testDatabase.database, ['offers'])).toEqual([]);
  });
});
