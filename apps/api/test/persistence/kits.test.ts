import { MemoryAgreementRepository } from '../../src/repositories/memory/agreements.js';
import { MemoryKitRepository } from '../../src/repositories/memory/kits.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTermsRepository } from '../../src/repositories/memory/terms.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { kitContract } from './kits.contract.js';

kitContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    kits: new MemoryKitRepository(store),
    unitOfWork,
    projects: new MemoryProjectRepository(store, unitOfWork),
    memberships: new MemoryMembershipRepository(store),
    users: new MemoryUserRepository(store, unitOfWork),
    terms: new MemoryTermsRepository(store, unitOfWork),
    agreements: new MemoryAgreementRepository(store, unitOfWork),
  });
});
