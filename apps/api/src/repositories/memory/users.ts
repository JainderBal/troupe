import type { User } from '../../domain/users.js';
import { FIRST_VERSION } from '../../domain/versioning.js';
import type { NewUser, UserRepository } from '../users.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export class MemoryUserRepository implements UserRepository {
  readonly #rows: MemoryTable<User>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'users');
  }

  get(id: string): Promise<User | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  getByClerkUserId(clerkUserId: string): Promise<User | null> {
    return Promise.resolve(this.#byClerkUserId(clerkUserId));
  }

  provision(user: NewUser): Promise<User> {
    const existing = this.#byClerkUserId(user.clerkUserId);
    if (existing) return Promise.resolve(existing);
    const stored: User = {
      ...user,
      handle: null,
      deletedAt: null,
      updatedAt: user.createdAt,
      version: FIRST_VERSION,
    };
    this.#rows.insert(stored);
    return Promise.resolve(structuredClone(stored));
  }

  #byClerkUserId(clerkUserId: string): User | null {
    return this.#rows.all().find((user) => user.clerkUserId === clerkUserId) ?? null;
  }
}
