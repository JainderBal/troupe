import {
  MemoryCancelRequestRepository,
  MemoryShipByWarningRepository,
} from '../../src/repositories/memory/cancel-requests.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { cancelRequestContract } from './cancel-requests.contract.js';

cancelRequestContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    cancelRequests: new MemoryCancelRequestRepository(store, unitOfWork),
    warnings: new MemoryShipByWarningRepository(store, unitOfWork),
    unitOfWork,
    projects: new MemoryProjectRepository(store, unitOfWork),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
