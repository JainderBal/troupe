import { DevIdentityProvider } from '../infra/dev-identity.js';
import type { Clock } from '../ports/clock.js';
import {
  DEV_USER_HEADER,
  type ExternalProfile,
  type IdentityProvider,
  type Verification,
} from '../ports/identity.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../repositories/memory/users.js';
import { IdentityService } from '../services/identity.js';

/** Headers that sign a test request in as the development user `name` (see DevIdentityProvider). */
export function signedInAs(name: string): Record<string, string> {
  return { [DEV_USER_HEADER]: name };
}

/**
 * A provider whose answers the test sets: `verification` for every request (or `failure` to
 * throw), and a profile per external id. It records which users were fetched.
 */
export class StubIdentityProvider implements IdentityProvider {
  readonly name = 'stub';
  verification: Verification = { ok: false, reason: 'missing' };
  failure: Error | null = null;
  readonly profiles = new Map<string, ExternalProfile>();
  readonly fetched: string[] = [];

  signIn(externalUserId: string, profile: Partial<ExternalProfile> = {}): void {
    this.verification = { ok: true, externalUserId };
    this.profiles.set(externalUserId, {
      externalUserId,
      email: `${externalUserId}@example.com`,
      emailVerified: true,
      firstName: null,
      lastName: null,
      username: null,
      avatarUrl: null,
      ...profile,
    });
  }

  verify(): Promise<Verification> {
    return this.failure ? Promise.reject(this.failure) : Promise.resolve(this.verification);
  }

  fetchUser(externalUserId: string): Promise<ExternalProfile | null> {
    this.fetched.push(externalUserId);
    return Promise.resolve(this.profiles.get(externalUserId) ?? null);
  }
}

export interface MemoryIdentityOptions {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Default: development sign-in with `X-Dev-User`. */
  readonly provider?: IdentityProvider;
  readonly store?: MemoryStore;
}

/** The identity service over memory repositories. */
export function createMemoryIdentity(options: MemoryIdentityOptions) {
  const store = options.store ?? new MemoryStore();
  const users = new MemoryUserRepository(store);
  const identity = new IdentityService({
    unitOfWork: new MemoryUnitOfWork(store, options.logger),
    users,
    provider: options.provider ?? new DevIdentityProvider(),
    clock: options.clock,
    ids: options.ids,
    logger: options.logger,
  });
  return { identity, users, store };
}
