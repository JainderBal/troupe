import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { userContract } from './users.contract.js';

const testDatabase = useTestDatabase();

userContract('postgres', async () => {
  const { db } = testDatabase.database;
  // Cascade: every table that points at users (social links, projects, ...) empties too.
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    memberships: new PostgresMembershipRepository(uow),
  };
});
