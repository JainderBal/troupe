import { ANONYMIZED, anonymizeUser, type User } from '../../domain/users.js';
import { FIRST_VERSION, nextVersion } from '../../domain/versioning.js';
import type {
  AnonymizeOutcome,
  ClerkChangeOutcome,
  ClerkProfileChange,
  NewUser,
  UserRepository,
} from '../users.js';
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

  applyClerkChange(
    change: ClerkProfileChange,
    create: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<ClerkChangeOutcome> {
    const { clerkUserId, ...fields } = change;
    const existing = this.#byClerkUserId(clerkUserId);
    if (!existing) {
      this.#rows.insert({
        id: create.id,
        clerkUserId,
        ...fields,
        handle: null,
        timezone: create.timezone,
        deletedAt: null,
        createdAt: create.at,
        updatedAt: create.at,
        version: FIRST_VERSION,
      });
      return Promise.resolve('created');
    }
    const stale =
      existing.clerkUpdatedAt !== null &&
      existing.clerkUpdatedAt.getTime() >= change.clerkUpdatedAt.getTime();
    if (existing.deletedAt !== null || stale) return Promise.resolve('ignored');
    this.#rows.update({
      ...existing,
      ...fields,
      updatedAt: create.at,
      version: nextVersion(existing.version),
    });
    return Promise.resolve('updated');
  }

  anonymize(
    clerkUserId: string,
    placeholder: { readonly id: string; readonly timezone: string; readonly at: Date },
  ): Promise<AnonymizeOutcome> {
    const existing = this.#byClerkUserId(clerkUserId);
    if (!existing) {
      this.#rows.insert({
        id: placeholder.id,
        clerkUserId,
        ...ANONYMIZED,
        timezone: placeholder.timezone,
        deletedAt: placeholder.at,
        clerkUpdatedAt: null,
        createdAt: placeholder.at,
        updatedAt: placeholder.at,
        version: FIRST_VERSION,
      });
      return Promise.resolve({ outcome: 'placeholder' });
    }
    if (existing.deletedAt !== null) return Promise.resolve({ outcome: 'already_deleted' });
    const user = anonymizeUser(existing, placeholder.at);
    this.#rows.update(user);
    return Promise.resolve({ outcome: 'anonymized', user });
  }

  #byClerkUserId(clerkUserId: string): User | null {
    return this.#rows.all().find((user) => user.clerkUserId === clerkUserId) ?? null;
  }
}
