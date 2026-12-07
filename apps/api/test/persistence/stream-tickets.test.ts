import { MemoryStreamTicketRepository } from '../../src/repositories/memory/realtime.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { streamTicketContract } from './stream-tickets.contract.js';

streamTicketContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    tickets: new MemoryStreamTicketRepository(store),
    users: new MemoryUserRepository(store, uow),
  });
});
