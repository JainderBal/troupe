import { MemoryRateLimitStore } from '../../src/infra/memory-rate-limit-store.js';
import { rateLimitStoreContract } from './rate-limit-store.contract.js';

rateLimitStoreContract('memory', () => Promise.resolve(new MemoryRateLimitStore()));
