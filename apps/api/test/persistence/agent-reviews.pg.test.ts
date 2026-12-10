import { PostgresAgentReviewRepository } from '../../src/infra/db/agent-review-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresSubmissionRepository } from '../../src/infra/db/submission-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { agentReviewContract } from './agent-reviews.contract.js';

const testDatabase = useTestDatabase();

agentReviewContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    agentReviews: new PostgresAgentReviewRepository(unitOfWork),
    submissions: new PostgresSubmissionRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    tasks: new PostgresTaskRepository(unitOfWork),
  };
});
