import { DevIdentityProvider } from '../infra/dev-identity.js';
import type { Clock } from '../ports/clock.js';
import {
  DEV_USER_HEADER,
  type ExternalProfile,
  type IdentityProvider,
  type IdentityWebhooks,
  type Verification,
} from '../ports/identity.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import { MemoryOutboxRepository } from '../repositories/memory/outbox.js';
import { MemoryApplicationRepository } from '../repositories/memory/applications.js';
import { MemoryMembershipRepository } from '../repositories/memory/projects.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../repositories/memory/users.js';
import { MemoryProcessedWebhookRepository } from '../repositories/memory/webhooks.js';
import { EventRecorder } from '../services/events.js';
import { IdentityService } from '../services/identity.js';
import { ProfileService } from '../services/profiles.js';
import { UserSyncService } from '../services/user-sync.js';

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
  readonly deleted: string[] = [];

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
      updatedAt: null,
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

  deleteUser(externalUserId: string): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    this.deleted.push(externalUserId);
    this.profiles.delete(externalUserId);
    return Promise.resolve();
  }
}

export interface MemoryIdentityOptions {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Default: development sign-in with `X-Dev-User`. */
  readonly provider?: IdentityProvider;
  /** Default: none, so every webhook is refused. */
  readonly webhooks?: IdentityWebhooks | null;
  readonly store?: MemoryStore;
}

/** Sign-in, webhook sync and profiles over one memory store, as the container wires them. */
export type MemoryIdentity = ReturnType<typeof createMemoryIdentity>;

export function createMemoryIdentity(options: MemoryIdentityOptions) {
  const { clock, ids, logger } = options;
  const store = options.store ?? new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, logger);
  const users = new MemoryUserRepository(store, unitOfWork);
  const outbox = new MemoryOutboxRepository(store, unitOfWork);
  const provider = options.provider ?? new DevIdentityProvider();
  const identity = new IdentityService({
    unitOfWork,
    users,
    provider,
    clock,
    ids,
    logger,
  });
  const userSync = new UserSyncService({
    unitOfWork,
    users,
    processedWebhooks: new MemoryProcessedWebhookRepository(store, unitOfWork),
    events: new EventRecorder({ outbox, ids, clock }),
    webhooks: options.webhooks ?? null,
    clock,
    ids,
    logger,
  });
  const profiles = new ProfileService({
    unitOfWork,
    users,
    memberships: new MemoryMembershipRepository(store),
    applications: new MemoryApplicationRepository(store),
    clock,
    logger,
  });
  return { identity, userSync, profiles, users, outbox, store, unitOfWork, provider };
}
