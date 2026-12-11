import { beforeEach, describe, expect, it } from 'vitest';
import type { User } from '../domain/users.js';
import { ClerkWebhookReceiver } from '../infra/clerk-webhooks.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { UserRepository } from '../repositories/users.js';
import {
  CLERK_UPDATED_AT,
  clerkEvent,
  clerkUser,
  type SignedWebhook,
  signedWebhook,
  webhookSecret,
} from '../testing/clerk.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, StubIdentityProvider } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';

const secret = webhookSecret();

function setup(options: { webhooks?: boolean } = {}) {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const logger = new MemoryLogger();
  const provider = new StubIdentityProvider();
  const memory = createMemoryIdentity({
    clock,
    ids: new SequentialIds(),
    logger,
    provider,
    webhooks:
      options.webhooks === false ? null : new ClerkWebhookReceiver({ signingSecret: secret }),
  });
  const deliver = (webhook: SignedWebhook) =>
    memory.userSync.receiveWebhook(new Headers(webhook.headers), webhook.body);
  const user = async (clerkUserId: string) => memory.users.getByClerkUserId(clerkUserId);
  const outboxEvents = () =>
    [...memory.store.table<OutboxEvent>('outbox_events').values()].map(({ type, payload }) => ({
      type,
      payload,
    }));
  return { ...memory, clock, logger, provider, deliver, user, outboxEvents };
}

/** A signed `user.updated` for `user_ada`, as Clerk had it at `at` (ms since the epoch). */
function updated(at: number, overrides: Record<string, unknown> = {}, id?: string) {
  return signedWebhook(
    secret,
    clerkEvent('user.updated', clerkUser('user_ada', { updated_at: at, ...overrides })),
    id === undefined ? {} : { id },
  );
}

function deleted(clerkUserId: string) {
  return signedWebhook(
    secret,
    clerkEvent('user.deleted', { id: clerkUserId, object: 'user', deleted: true }),
  );
}

describe('UserSyncService', () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup();
  });

  it('creates a user Clerk reports before they ever called Troupe', async () => {
    expect(await ctx.deliver(updated(CLERK_UPDATED_AT))).toBe('processed');
    expect(await ctx.user('user_ada')).toMatchObject({
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      clerkUpdatedAt: new Date(CLERK_UPDATED_AT),
      version: 1,
    });
    expect(ctx.logger.find('webhook processed')?.fields).toMatchObject({
      provider: 'clerk',
      event: 'user.changed',
      outcome: 'created',
    });
  });

  it('applies a newer change and ignores an older one that arrives late', async () => {
    await ctx.deliver(updated(CLERK_UPDATED_AT));
    const renamed = updated(CLERK_UPDATED_AT + 2_000, {
      first_name: 'Augusta',
      has_image: false,
      primary_email_address_id: 'idn_other',
    });
    const stale = updated(CLERK_UPDATED_AT + 1_000, { first_name: 'Stale' });

    expect(await ctx.deliver(renamed)).toBe('processed');
    expect(await ctx.deliver(stale)).toBe('processed');

    expect(await ctx.user('user_ada')).toMatchObject({
      displayName: 'Augusta Lovelace',
      email: 'ada@other.example.com',
      avatarUrl: null,
      clerkUpdatedAt: new Date(CLERK_UPDATED_AT + 2_000),
      updatedAt: ctx.clock.now(),
      version: 2,
    });
    const outcomes = ctx.logger.entries
      .filter((entry) => entry.message === 'webhook processed')
      .map((entry) => entry.fields.outcome);
    expect(outcomes).toEqual(['created', 'updated', 'ignored']);
  });

  it('ignores a change no newer than the profile read at first sign-in', async () => {
    ctx.provider.signIn('user_ada', {
      firstName: 'Ada',
      updatedAt: new Date(CLERK_UPDATED_AT + 5_000),
    });
    await ctx.identity.authenticate(new Headers());

    await ctx.deliver(updated(CLERK_UPDATED_AT, { first_name: 'Older' }));

    expect((await ctx.user('user_ada'))?.displayName).toBe('Ada');
  });

  it('handles a delivery once, however often it comes', async () => {
    const webhook = updated(CLERK_UPDATED_AT, {}, 'msg_repeated');
    expect(await ctx.deliver(webhook)).toBe('processed');
    expect(await ctx.deliver(webhook)).toBe('duplicate');
    expect(await ctx.deliver(updated(CLERK_UPDATED_AT + 1_000, {}, 'msg_repeated'))).toBe(
      'duplicate',
    );
    expect((await ctx.user('user_ada'))?.version).toBe(1);
  });

  it('forgets the delivery when its change fails, so the retry is handled', async () => {
    const failing = setup();
    const original = failing.users.applyClerkChange.bind(failing.users);
    let calls = 0;
    (failing.users as { applyClerkChange: UserRepository['applyClerkChange'] }).applyClerkChange = (
      ...args
    ) => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('database down')) : original(...args);
    };
    const webhook = updated(CLERK_UPDATED_AT, {}, 'msg_retried');

    await expect(failing.deliver(webhook)).rejects.toThrow('database down');
    expect(await failing.deliver(webhook)).toBe('processed');
    expect(await failing.user('user_ada')).not.toBeNull();
  });

  it('keeps a drawn avatar the person picked when Clerk sends an update', async () => {
    await ctx.deliver(updated(CLERK_UPDATED_AT));
    const user = (await ctx.user('user_ada')) as User;
    await ctx.users.saveProfile({ ...user, avatarUrl: 'troupe:avatar/cook/2/m' });

    await ctx.deliver(updated(CLERK_UPDATED_AT + 1000, {}, 'msg_later'));

    expect(await ctx.user('user_ada')).toMatchObject({ avatarUrl: 'troupe:avatar/cook/2/m' });
  });

  it('anonymizes a deleted user, records user.deleted and refuses their sign-in', async () => {
    ctx.provider.signIn('user_ada', { email: 'ada@example.com', firstName: 'Ada' });
    const before = await ctx.identity.authenticate(new Headers());
    if (!before.ok) throw new Error('expected a signed-in user');

    expect(await ctx.deliver(deleted('user_ada'))).toBe('processed');

    const user = (await ctx.user('user_ada')) as User;
    expect(user).toMatchObject({
      id: before.user.id,
      email: null,
      emailVerified: false,
      displayName: 'Deleted user',
      handle: null,
      avatarUrl: null,
      deletedAt: ctx.clock.now(),
      version: 2,
    });
    expect(ctx.outboxEvents()).toEqual([
      { type: 'user.deleted', payload: { userId: before.user.id } },
    ]);
    expect(await ctx.identity.authenticate(new Headers())).toEqual({
      ok: false,
      reason: 'deleted',
    });
  });

  it('never brings a deleted user back, and deletes once', async () => {
    await ctx.deliver(updated(CLERK_UPDATED_AT));
    await ctx.deliver(deleted('user_ada'));
    await ctx.deliver(deleted('user_ada'));
    await ctx.deliver(updated(CLERK_UPDATED_AT + 60_000, { first_name: 'Back' }));

    expect(await ctx.user('user_ada')).toMatchObject({ displayName: 'Deleted user', version: 2 });
    expect(ctx.outboxEvents()).toHaveLength(1);
    const outcomes = ctx.logger.entries
      .filter((entry) => entry.message === 'webhook processed')
      .map((entry) => entry.fields.outcome);
    expect(outcomes).toEqual(['created', 'anonymized', 'already_deleted', 'ignored']);
  });

  it('keeps a deletion that arrives before the user was created from being undone', async () => {
    expect(await ctx.deliver(deleted('user_early'))).toBe('processed');
    await ctx.deliver(signedWebhook(secret, clerkEvent('user.created', clerkUser('user_early'))));

    expect(await ctx.user('user_early')).toMatchObject({
      displayName: 'Deleted user',
      email: null,
    });
    expect(ctx.outboxEvents()).toEqual([]);
  });

  it('passes over events Troupe does not use', async () => {
    const session = signedWebhook(secret, clerkEvent('session.created', { id: 'sess_1' }));
    expect(await ctx.deliver(session)).toBe('ignored');
    expect(ctx.store.table('processed_webhooks').size).toBe(0);
  });

  it('refuses unsigned and unreadable deliveries, and everything without a secret', async () => {
    const forged = signedWebhook(webhookSecret(), clerkEvent('user.deleted', { id: 'user_ada' }));
    expect(await ctx.deliver(forged)).toBe('refused');
    expect(await ctx.deliver(signedWebhook(secret, { data: {} }))).toBe('invalid');
    expect(ctx.logger.find('webhook refused')?.fields).toEqual({
      provider: 'clerk',
      reason: 'signature',
    });

    const unconfigured = setup({ webhooks: false });
    expect(await unconfigured.deliver(updated(CLERK_UPDATED_AT))).toBe('refused');
    expect(await unconfigured.user('user_ada')).toBeNull();
  });

  it('logs no address, name or request details', async () => {
    await ctx.deliver(updated(CLERK_UPDATED_AT));
    await ctx.deliver(deleted('user_ada'));
    const logged = JSON.stringify(ctx.logger.entries);
    for (const value of ['ada@example.com', 'Lovelace', '203.0.113.9']) {
      expect(logged).not.toContain(value);
    }
  });
});
