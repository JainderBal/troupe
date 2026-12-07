import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { PostgresSampleRepository } from './sample.js';
import { sampleRepositoryContract } from './sample-repository.contract.js';

const testDatabase = useTestDatabase();

sampleRepositoryContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate contract_samples');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return { uow, repo: new PostgresSampleRepository(uow) };
});
