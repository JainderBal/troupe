import { MemoryCostChangeRepository } from '../../src/repositories/memory/cost-changes.js';
import { MemoryCostRepository } from '../../src/repositories/memory/costs.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTaskRepository } from '../../src/repositories/memory/tasks.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { costContract } from './costs.contract.js';

costContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    costs: new MemoryCostRepository(store, unitOfWork),
    changes: new MemoryCostChangeRepository(store, unitOfWork),
    unitOfWork,
    projects: new MemoryProjectRepository(store, unitOfWork),
    tasks: new MemoryTaskRepository(store),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
