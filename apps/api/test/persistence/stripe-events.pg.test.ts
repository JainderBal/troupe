import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresStripeEventRepository } from '../../src/infra/db/stripe-event-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { stripeEventContract } from './stripe-events.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate stripe_events');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return { stripeEvents: new PostgresStripeEventRepository(unitOfWork), unitOfWork };
}

stripeEventContract('postgres', harness);

describe('Stripe events in Postgres', () => {
  it('refuse an id, endpoint, account, type, status, attempt count or error outside the rules', async () => {
    await harness();
    const { db } = testDatabase.database;
    const at = new Date('2026-12-09T10:00:00.000Z');
    const refused = async (query: SQL) => {
      try {
        await db.execute(query);
        return undefined;
      } catch (error) {
        return sqlStateOf(error);
      }
    };
    const event = ({
      id = 'evt_1',
      endpoint = 'platform',
      account = null as string | null,
      type = 'checkout.session.completed',
      status = 'pending',
      attempts = 0,
      lastError = null as string | null,
      processedAt = null as Date | null,
    } = {}) => sql`
      insert into stripe_events
        (id, endpoint, type, account, payload, created_at, received_at, status, attempts,
         last_error, processed_at)
      values (${id}, ${endpoint}, ${type}, ${account}, '{}'::jsonb, ${at}, ${at}, ${status},
              ${attempts}, ${lastError}, ${processedAt})`;

    expect(await refused(event({ id: 'cs_test_1' }))).toBe('23514');
    expect(await refused(event({ endpoint: 'billing' }))).toBe('23514');
    // A connected account's event names its account, and the platform's never does.
    expect(await refused(event({ account: 'acct_1Test' }))).toBe('23514');
    expect(await refused(event({ endpoint: 'connect' }))).toBe('23514');
    expect(await refused(event({ type: '' }))).toBe('23514');
    expect(await refused(event({ status: 'done' }))).toBe('23514');
    expect(await refused(event({ attempts: -1 }))).toBe('23514');
    expect(await refused(event({ lastError: '' }))).toBe('23514');
    expect(await refused(event({ lastError: 'x'.repeat(1_001) }))).toBe('23514');
    // Processed or ignored says when.
    expect(await refused(event({ status: 'ignored' }))).toBe('23514');
    expect(await refused(event({ status: 'processed', processedAt: at }))).toBeUndefined();
    expect(await refused(event())).toBe('23505');
    expect(
      await refused(
        event({
          id: 'evt_2',
          endpoint: 'connect',
          account: 'acct_1Test',
          status: 'failed',
          attempts: 10,
          lastError: 'x'.repeat(1_000),
        }),
      ),
    ).toBeUndefined();
  });
});
