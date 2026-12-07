import {
  MemoryOutboxRepository,
  MemoryProcessedEventRepository,
} from '../../src/repositories/memory/outbox.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { outboxContract } from './outbox.contract.js';

outboxContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    uow,
    outbox: new MemoryOutboxRepository(store, uow),
    processed: new MemoryProcessedEventRepository(store, uow),
  });
});
