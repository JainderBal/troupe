import { PostgresIdempotencyStore } from '../../src/infra/db/idempotency-store.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { idempotencyStoreContract } from './idempotency-store.contract.js';

const testDatabase = useTestDatabase();

idempotencyStoreContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate idempotency_keys');
  return new PostgresIdempotencyStore(db);
});
