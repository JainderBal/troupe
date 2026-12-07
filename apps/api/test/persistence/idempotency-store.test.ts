import { MemoryIdempotencyStore } from '../../src/infra/memory-idempotency-store.js';
import { idempotencyStoreContract } from './idempotency-store.contract.js';

idempotencyStoreContract('memory', () => Promise.resolve(new MemoryIdempotencyStore()));
