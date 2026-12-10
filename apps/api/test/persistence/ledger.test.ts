import {
  MemoryIncomeRepository,
  MemoryLedgerRepository,
  MemoryReconciliationRepository,
} from '../../src/repositories/memory/ledger.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { ledgerContract } from './ledger.contract.js';

ledgerContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    income: new MemoryIncomeRepository(store, unitOfWork),
    ledger: new MemoryLedgerRepository(store, unitOfWork),
    reconciliations: new MemoryReconciliationRepository(store),
    unitOfWork,
    projects: new MemoryProjectRepository(store, unitOfWork),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
