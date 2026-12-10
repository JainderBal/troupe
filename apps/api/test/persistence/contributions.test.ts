import { MemoryContributionRepository } from '../../src/repositories/memory/contributions.js';
import { MemoryCostRepository } from '../../src/repositories/memory/costs.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { contributionContract } from './contributions.contract.js';

contributionContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    contributions: new MemoryContributionRepository(store, unitOfWork),
    unitOfWork,
    costs: new MemoryCostRepository(store, unitOfWork),
    projects: new MemoryProjectRepository(store, unitOfWork),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
