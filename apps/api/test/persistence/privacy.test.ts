import {
  MemoryDataExportRepository,
  MemoryPrivacyRequestRepository,
} from '../../src/repositories/memory/privacy.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { privacyContract } from './privacy.contract.js';

privacyContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    exports: new MemoryDataExportRepository(store, unitOfWork),
    requests: new MemoryPrivacyRequestRepository(store, unitOfWork),
    unitOfWork,
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
