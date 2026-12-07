import {
  PostgresEmailRepository,
  PostgresEmailSuppressionRepository,
} from '../../src/infra/db/email-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { emailContract } from './emails.contract.js';

const testDatabase = useTestDatabase();

emailContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate emails, email_suppressions');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    emails: new PostgresEmailRepository(uow),
    suppressions: new PostgresEmailSuppressionRepository(uow),
  };
});
