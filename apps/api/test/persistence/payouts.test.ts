import { MemoryIncomeRepository } from '../../src/repositories/memory/ledger.js';
import {
  MemoryPayoutRepository,
  MemoryPayoutUnwindRepository,
  MemoryTransferRepository,
} from '../../src/repositories/memory/payouts.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { payoutContract } from './payouts.contract.js';

payoutContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    payouts: new MemoryPayoutRepository(store, unitOfWork),
    transfers: new MemoryTransferRepository(store, unitOfWork),
    unwinds: new MemoryPayoutUnwindRepository(store, unitOfWork),
    unitOfWork,
    projects: new MemoryProjectRepository(store, unitOfWork),
    memberships: new MemoryMembershipRepository(store),
    users: new MemoryUserRepository(store, unitOfWork),
    income: new MemoryIncomeRepository(store, unitOfWork),
  });
});
