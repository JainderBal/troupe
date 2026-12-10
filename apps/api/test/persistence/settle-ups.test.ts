import { MemoryAgreementRepository } from '../../src/repositories/memory/agreements.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemorySettleUpRepository } from '../../src/repositories/memory/settle-ups.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTermsRepository } from '../../src/repositories/memory/terms.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { settleUpContract } from './settle-ups.contract.js';

settleUpContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    settleUps: new MemorySettleUpRepository(store, unitOfWork),
    unitOfWork,
    projects: new MemoryProjectRepository(store, unitOfWork),
    users: new MemoryUserRepository(store, unitOfWork),
    terms: new MemoryTermsRepository(store, unitOfWork),
    agreements: new MemoryAgreementRepository(store, unitOfWork),
  });
});
