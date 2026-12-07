import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryProcessedWebhookRepository } from '../../src/repositories/memory/webhooks.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { processedWebhookContract } from './webhooks.contract.js';

processedWebhookContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, silentLogger);
  return Promise.resolve({ uow, processed: new MemoryProcessedWebhookRepository(store, uow) });
});
