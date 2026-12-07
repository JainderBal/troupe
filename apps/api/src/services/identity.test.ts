import { beforeEach, describe, expect, it } from 'vitest';
import { ExternalService, Unauthenticated } from '../domain/errors.js';
import type { User } from '../domain/users.js';
import type { MemoryStore } from '../repositories/memory/store.js';
import type { MemoryUserRepository } from '../repositories/memory/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, StubIdentityProvider } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { type IdentityService, signInRequired } from './identity.js';

const request = new Headers();

describe('IdentityService', () => {
  let provider: StubIdentityProvider;
  let identity: IdentityService;
  let users: MemoryUserRepository;
  let store: MemoryStore;
  let logger: MemoryLogger;
  let clock: FixedClock;

  beforeEach(() => {
    provider = new StubIdentityProvider();
    logger = new MemoryLogger();
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    ({ identity, users, store } = createMemoryIdentity({
      clock,
      ids: new SequentialIds(),
      logger,
      provider,
    }));
  });

  it('passes on a failed verification without looking anyone up', async () => {
    provider.verification = { ok: false, reason: 'expired' };
    expect(await identity.authenticate(request)).toEqual({ ok: false, reason: 'expired' });
    expect(provider.fetched).toEqual([]);
  });

  it("creates the user from the provider's profile the first time they are seen", async () => {
    provider.signIn('user_ada', {
      email: ' Ada@Example.COM ',
      firstName: 'Ada',
      lastName: 'Lovelace',
      avatarUrl: 'https://img.clerk.test/ada.png',
      updatedAt: new Date('2026-01-31T09:00:00.000Z'),
    });

    const result = await identity.authenticate(request);

    const user: User = {
      id: '00000000-0000-7000-8000-000000000001',
      clerkUserId: 'user_ada',
      email: 'ada@example.com',
      emailVerified: true,
      displayName: 'Ada Lovelace',
      displayNameChosen: false,
      handle: null,
      avatarUrl: 'https://img.clerk.test/ada.png',
      bio: null,
      niches: [],
      timezone: 'UTC',
      deletedAt: null,
      clerkUpdatedAt: new Date('2026-01-31T09:00:00.000Z'),
      createdAt: clock.now(),
      updatedAt: clock.now(),
      version: 1,
    };
    expect(result).toEqual({ ok: true, actor: { userId: user.id, via: 'web' }, user });
    expect(await users.get(user.id)).toEqual(user);
    expect(logger.find('user provisioned')?.fields).toEqual({
      userId: user.id,
      provider: 'stub',
    });
  });

  it('finds a known user without asking the provider again', async () => {
    provider.signIn('user_ada');
    const first = await identity.authenticate(request);
    const second = await identity.authenticate(request);
    expect(second).toEqual(first);
    expect(provider.fetched).toEqual(['user_ada']);
  });

  it('creates one user when the first requests race', async () => {
    provider.signIn('user_ada');
    const results = await Promise.all([1, 2, 3].map(() => identity.authenticate(request)));
    const ids = results.map((result) => (result.ok ? result.user.id : null));
    expect(new Set(ids)).toEqual(new Set(['00000000-0000-7000-8000-000000000001']));
    expect(logger.entries.filter((entry) => entry.message === 'user provisioned')).toHaveLength(1);
  });

  it('keeps an unverified address unverified, and drops one that is not an address', async () => {
    provider.signIn('user_new', { email: 'new@example.com', emailVerified: false });
    const unverified = await identity.authenticate(request);
    expect(unverified).toMatchObject({ user: { email: 'new@example.com', emailVerified: false } });

    provider.signIn('user_odd', { email: 'not an address', username: 'odd' });
    const odd = await identity.authenticate(request);
    expect(odd).toMatchObject({ user: { email: null, emailVerified: false, displayName: 'odd' } });
  });

  it('refuses a session for someone the provider no longer knows, storing nothing', async () => {
    provider.verification = { ok: true, externalUserId: 'user_gone' };
    expect(await identity.authenticate(request)).toEqual({ ok: false, reason: 'invalid' });
    expect(await users.getByClerkUserId('user_gone')).toBeNull();
  });

  it('refuses a deleted account', async () => {
    provider.signIn('user_ada');
    const result = await identity.authenticate(request);
    if (!result.ok) throw new Error('expected a signed-in user');
    store.table<User>('users').set(result.user.id, { ...result.user, deletedAt: clock.now() });

    expect(await identity.authenticate(request)).toEqual({ ok: false, reason: 'deleted' });
  });

  it('refuses an agent token without asking the provider: it works only at /mcp', async () => {
    provider.signIn('user_ada');
    for (const credential of [`trp_${'a'.repeat(8)}_${'b'.repeat(32)}`, 'trp_anything']) {
      const headers = new Headers({ Authorization: `Bearer ${credential}` });
      expect(await identity.authenticate(headers)).toEqual({ ok: false, reason: 'agent_token' });
    }
    expect(provider.fetched).toEqual([]);
  });

  it('lets a provider outage through as ExternalService', async () => {
    provider.failure = new ExternalService('clerk', 'clerk_unavailable', 'Clerk is down.');
    await expect(identity.authenticate(request)).rejects.toBeInstanceOf(ExternalService);
  });
});

describe('signInRequired', () => {
  it.each([
    ['missing', 'unauthenticated'],
    ['invalid', 'session_invalid'],
    ['expired', 'session_expired'],
    ['deleted', 'account_deleted'],
    ['agent_token', 'agent_token_not_accepted'],
  ] as const)('turns %s into an Unauthenticated error coded %s', (reason, code) => {
    const error = signInRequired(reason);
    expect(error).toBeInstanceOf(Unauthenticated);
    expect(error.code).toBe(code);
  });
});
