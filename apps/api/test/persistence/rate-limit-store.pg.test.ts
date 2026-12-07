import { PostgresRateLimitStore } from '../../src/infra/db/rate-limit-store.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { rateLimitStoreContract } from './rate-limit-store.contract.js';

const testDatabase = useTestDatabase();

rateLimitStoreContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate rate_limit_counters');
  return new PostgresRateLimitStore(db);
});
