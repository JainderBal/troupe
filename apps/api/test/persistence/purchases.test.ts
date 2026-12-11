import { MemoryOfferRepository } from '../../src/repositories/memory/offers.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryPurchaseRepository } from '../../src/repositories/memory/purchases.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { purchaseContract } from './purchases.contract.js';

purchaseContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    purchases: new MemoryPurchaseRepository(store, unitOfWork),
    unitOfWork,
    offers: new MemoryOfferRepository(store, unitOfWork),
    projects: new MemoryProjectRepository(store, unitOfWork),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
