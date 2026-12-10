import { MemoryCampaignRepository } from '../../src/repositories/memory/campaigns.js';
import { MemoryIncomeRepository } from '../../src/repositories/memory/ledger.js';
import { MemoryPledgeRepository } from '../../src/repositories/memory/pledges.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { campaignContract } from './campaigns.contract.js';

campaignContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    campaigns: new MemoryCampaignRepository(store, unitOfWork),
    pledges: new MemoryPledgeRepository(store, unitOfWork),
    unitOfWork,
    income: new MemoryIncomeRepository(store, unitOfWork),
    projects: new MemoryProjectRepository(store, unitOfWork),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
