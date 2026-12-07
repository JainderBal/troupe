import { MemoryOpsRepository } from '../../src/repositories/memory/ops.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTaskRepository } from '../../src/repositories/memory/tasks.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { opsContract } from './ops.contract.js';

opsContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    users: new MemoryUserRepository(store, uow),
    projects: new MemoryProjectRepository(store, uow),
    tasks: new MemoryTaskRepository(store),
    ops: new MemoryOpsRepository(store),
  });
});
