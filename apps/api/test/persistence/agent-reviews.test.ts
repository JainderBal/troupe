import { MemoryAgentReviewRepository } from '../../src/repositories/memory/agent-reviews.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemorySubmissionRepository } from '../../src/repositories/memory/submissions.js';
import { MemoryTaskRepository } from '../../src/repositories/memory/tasks.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { agentReviewContract } from './agent-reviews.contract.js';

agentReviewContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    agentReviews: new MemoryAgentReviewRepository(store),
    submissions: new MemorySubmissionRepository(store),
    users: new MemoryUserRepository(store, unitOfWork),
    projects: new MemoryProjectRepository(store, unitOfWork),
    tasks: new MemoryTaskRepository(store),
  });
});
