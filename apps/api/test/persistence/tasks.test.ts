import {
  MemoryProjectRepository,
  MemoryMembershipRepository,
} from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTaskRepository } from '../../src/repositories/memory/tasks.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { taskContract } from './tasks.contract.js';

taskContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    users: new MemoryUserRepository(store, uow),
    projects: new MemoryProjectRepository(store, uow),
    memberships: new MemoryMembershipRepository(store),
    tasks: new MemoryTaskRepository(store),
  });
});
