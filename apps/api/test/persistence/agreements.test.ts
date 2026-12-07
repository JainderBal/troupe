import { MemoryAgreementRepository } from '../../src/repositories/memory/agreements.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTermsRepository } from '../../src/repositories/memory/terms.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { agreementsContract } from './agreements.contract.js';

agreementsContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    uow,
    users: new MemoryUserRepository(store, uow),
    projects: new MemoryProjectRepository(store, uow),
    terms: new MemoryTermsRepository(store, uow),
    agreements: new MemoryAgreementRepository(store, uow),
  });
});
