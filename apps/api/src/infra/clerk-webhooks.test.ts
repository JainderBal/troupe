import { describe, expect, it } from 'vitest';
import {
  CLERK_UPDATED_AT,
  clerkEvent,
  clerkUser,
  signedWebhook,
  webhookSecret,
} from '../testing/clerk.js';
import { ClerkWebhookReceiver } from './clerk-webhooks.js';

const secret = webhookSecret();
const receiver = new ClerkWebhookReceiver({ signingSecret: secret });

async function receive(webhook: { headers: Record<string, string>; body: string }) {
  return receiver.receive(new Headers(webhook.headers), webhook.body);
}

describe('ClerkWebhookReceiver', () => {
  it('reads a signed user change as a profile with its update time', async () => {
    const webhook = signedWebhook(secret, clerkEvent('user.updated', clerkUser('user_ada')), {
      id: 'msg_1',
    });

    expect(await receive(webhook)).toEqual({
      ok: true,
      deliveryId: 'msg_1',
      event: {
        type: 'user.changed',
        profile: {
          externalUserId: 'user_ada',
          email: 'ada@example.com',
          emailVerified: true,
          firstName: 'Ada',
          lastName: 'Lovelace',
          username: 'ada',
          avatarUrl: 'https://img.clerk.test/ada.png',
          updatedAt: new Date(CLERK_UPDATED_AT),
        },
      },
    });
  });

  it('reads a created user the same way, and a deletion as the id alone', async () => {
    const created = await receive(
      signedWebhook(secret, clerkEvent('user.created', clerkUser('user_new'))),
    );
    expect(created).toMatchObject({ ok: true, event: { type: 'user.changed' } });

    const deleted = await receive(
      signedWebhook(
        secret,
        clerkEvent('user.deleted', { id: 'user_ada', object: 'user', deleted: true }),
      ),
    );
    expect(deleted).toMatchObject({
      ok: true,
      event: { type: 'user.deleted', externalUserId: 'user_ada' },
    });
  });

  it('passes on events Troupe does not use', async () => {
    const webhook = signedWebhook(secret, clerkEvent('session.created', { id: 'sess_1' }));
    expect(await receive(webhook)).toMatchObject({
      ok: true,
      event: { type: 'other', name: 'session.created' },
    });
  });

  it.each([
    [
      'another secret',
      () => signedWebhook(webhookSecret(), clerkEvent('user.updated', clerkUser('user_ada'))),
    ],
    [
      'a changed body',
      () => {
        const webhook = signedWebhook(secret, clerkEvent('user.updated', clerkUser('user_ada')));
        return { ...webhook, body: webhook.body.replace('Ada', 'Eve') };
      },
    ],
    [
      'a timestamp ten minutes old',
      () =>
        signedWebhook(secret, clerkEvent('user.updated', clerkUser('user_ada')), {
          at: new Date(Date.now() - 10 * 60_000),
        }),
    ],
    [
      'missing headers',
      () => {
        const webhook = signedWebhook(secret, clerkEvent('user.updated', clerkUser('user_ada')));
        return { body: webhook.body, headers: { 'content-type': 'application/json' } };
      },
    ],
  ])('refuses a webhook with %s as unsigned', async (_case, webhook) => {
    expect(await receive(webhook())).toEqual({ ok: false, reason: 'signature' });
  });

  it.each([
    ['a user without an id', clerkEvent('user.updated', { first_name: 'Ada' })],
    [
      'a user without an update time',
      clerkEvent('user.updated', clerkUser('user_ada', { updated_at: null })),
    ],
    ['a deletion without an id', clerkEvent('user.deleted', { deleted: true })],
    ['no event type', { data: {} }],
  ])('refuses a signed webhook with %s as unreadable', async (_case, payload) => {
    expect(await receive(signedWebhook(secret, payload))).toEqual({
      ok: false,
      reason: 'payload',
    });
  });
});
