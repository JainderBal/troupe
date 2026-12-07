import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { userContract } from './users.contract.js';

userContract('memory', () => Promise.resolve(new MemoryUserRepository(new MemoryStore())));
