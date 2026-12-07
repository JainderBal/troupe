import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTermsRepository } from '../../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { termsContract } from './terms.contract.js';

const testDatabase = useTestDatabase();

termsContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    terms: new PostgresTermsRepository(uow),
  };
});
