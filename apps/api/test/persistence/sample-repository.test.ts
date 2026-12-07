import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { MemorySampleRepository } from './sample.js';
import { sampleRepositoryContract } from './sample-repository.contract.js';

sampleRepositoryContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({ uow, repo: new MemorySampleRepository(store, uow) });
});
