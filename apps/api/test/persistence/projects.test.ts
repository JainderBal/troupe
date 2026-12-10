import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../../src/repositories/memory/projects.js';
import { MemoryRoleRepository } from '../../src/repositories/memory/roles.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { projectContract } from './projects.contract.js';

projectContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    uow,
    users: new MemoryUserRepository(store, uow),
    projects: new MemoryProjectRepository(store, uow),
    memberships: new MemoryMembershipRepository(store),
    roles: new MemoryRoleRepository(store),
  });
});
