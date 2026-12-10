import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryStripeEventRepository } from '../../src/repositories/memory/stripe-events.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { stripeEventContract } from './stripe-events.contract.js';

stripeEventContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    stripeEvents: new MemoryStripeEventRepository(store, unitOfWork),
    unitOfWork,
  });
});
