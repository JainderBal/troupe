import {
  MemoryEmailRepository,
  MemoryEmailSuppressionRepository,
} from '../../src/repositories/memory/emails.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { emailContract } from './emails.contract.js';

emailContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    uow,
    emails: new MemoryEmailRepository(store, uow),
    suppressions: new MemoryEmailSuppressionRepository(store),
  });
});
