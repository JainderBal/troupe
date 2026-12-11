import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentTokenText, base32 } from '../../domain/agent-tokens.js';
import { ExternalService } from '../../domain/errors.js';
import type { User } from '../../domain/users.js';
import { DEV_USER_HEADER } from '../../ports/identity.js';
import { FixedClock } from '../../testing/fixed-clock.js';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import { createMemoryIdentity, signedInAs, StubIdentityProvider } from '../../testing/identity.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { SequentialIds } from '../../testing/sequential-ids.js';
import type { Problem } from '../problem.js';
import type { SignIn } from '../types.js';
import { actorOf, isPublicApiPath } from './authentication.js';

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

/** A test app signing requests in through a stub provider the test controls. */
function withStubProvider() {
  const provider = new StubIdentityProvider();
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const memory = createMemoryIdentity({
    clock,
    ids: new SequentialIds(),
    logger: new MemoryLogger(),
    provider,
  });
  const { app } = createTestApp({ identity: memory });
  return { app, ...memory, provider };
}

describe('authentication', () => {
  it('refuses a signed-out request with 401 and a Bearer challenge', async () => {
    const { app } = createTestApp();
    const response = await app.request('/api/v1/me');

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="troupe"');
    expect(await problemOf(response)).toMatchObject({
      type: 'urn:troupe:problem:unauthenticated',
      code: 'unauthenticated',
      detail: 'Sign in to continue.',
    });
  });

  it('returns the signed-in user, created on the first request, with its version', async () => {
    const { app, logger } = createTestApp();

    const response = await app.request('/api/v1/me', { headers: signedInAs('ada') });

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"1"');
    const me = (await response.json()) as Record<string, unknown>;
    expect(me).toEqual({
      id: expect.any(String) as string,
      email: 'ada@dev.troupe.localhost',
      emailVerified: true,
      displayName: 'ada',
      handle: null,
      avatarUrl: null,
      bio: null,
      niches: [],
      socialLinks: [],
      timezone: 'UTC',
      createdAt: '2026-02-01T10:00:00.000Z',
      version: 1,
    });
    const again = await app.request('/api/v1/me', { headers: signedInAs('ada') });
    expect(await again.json()).toEqual(me);
    const access = logger.entries.filter((entry) => entry.message === 'request');
    expect(access.at(-1)?.fields).toMatchObject({ path: '/api/v1/me', userId: me.id });
  });

  it.each([
    ['invalid', 'session_invalid'],
    ['expired', 'session_expired'],
  ] as const)('refuses a %s session as %s, challenging the token', async (reason, code) => {
    const { app, provider } = withStubProvider();
    provider.verification = { ok: false, reason };

    const response = await app.request('/api/v1/me');

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="troupe", error="invalid_token"',
    );
    expect((await problemOf(response)).code).toBe(code);
  });

  it('refuses a deleted account', async () => {
    const { app, provider, store } = withStubProvider();
    provider.signIn('user_ada');
    expect((await app.request('/api/v1/me')).status).toBe(200);
    const users = store.table<User>('users');
    for (const user of users.values()) users.set(user.id, { ...user, deletedAt: new Date() });

    const response = await app.request('/api/v1/me');

    expect(response.status).toBe(401);
    expect((await problemOf(response)).code).toBe('account_deleted');
  });

  it('refuses an agent token without asking the provider: it works only at /mcp', async () => {
    const { app, provider } = withStubProvider();
    provider.signIn('user_ada');
    const token = agentTokenText(base32(randomBytes(5)), base32(randomBytes(20)));

    const response = await app.request('/api/v1/me', {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="troupe", error="invalid_token"',
    );
    expect((await problemOf(response)).code).toBe('agent_token_not_accepted');
    expect(provider.fetched).toEqual([]);
  });

  it('answers 502 when the provider is down, but keeps public routes working', async () => {
    const { app, provider } = withStubProvider();
    provider.failure = new ExternalService('clerk', 'clerk_unavailable', 'Clerk is down.');

    const me = await app.request('/api/v1/me', { headers: { Authorization: 'Bearer token' } });
    expect(me.status).toBe(502);
    expect(await problemOf(me)).toMatchObject({
      code: 'clerk_unavailable',
      details: { service: 'clerk' },
    });

    const meta = await app.request('/api/v1/meta', { headers: { Authorization: 'Bearer token' } });
    expect(meta.status).toBe(200);
  });

  it('serves public paths signed out', async () => {
    const { app } = createTestApp();
    expect((await app.request('/api/v1/meta')).status).toBe(200);
    expect(isPublicApiPath('/api/v1/meta')).toBe(true);
    expect(isPublicApiPath('/api/v1/public/events/launch')).toBe(true);
    expect(isPublicApiPath('/api/v1/me')).toBe(false);
    expect(isPublicApiPath('/api/v1/meta/more')).toBe(false);
    expect(isPublicApiPath('/api/v1/publicity')).toBe(false);
    // Realtime streams check their ticket themselves; asking for one needs a session.
    expect(isPublicApiPath('/api/v1/realtime/me/stream')).toBe(true);
    expect(isPublicApiPath(`/api/v1/realtime/projects/${randomUUID()}/stream`)).toBe(true);
    expect(isPublicApiPath('/api/v1/realtime/tickets')).toBe(false);
    expect(isPublicApiPath('/api/v1/realtime/projects/a/b/stream')).toBe(false);
    expect(isPublicApiPath('/api/v1/realtime/me/stream/more')).toBe(false);
  });

  it('lets browsers send X-Dev-User only when development sign-in is on', async () => {
    const preflight = (signIn: SignIn) =>
      createTestApp({ settings: { signIn } }).app.request('/api/v1/me', {
        method: 'OPTIONS',
        headers: {
          Origin: TEST_WEB_ORIGIN,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': DEV_USER_HEADER,
        },
      });

    const allowed =
      (await preflight({ mode: 'dev' })).headers.get('access-control-allow-headers') ?? '';
    expect(allowed.toLowerCase()).toContain('x-dev-user');
    const clerk: SignIn = { mode: 'clerk', publishableKey: `pk_test_${'a'.repeat(22)}` };
    const refused = (await preflight(clerk)).headers.get('access-control-allow-headers') ?? '';
    expect(refused.toLowerCase()).not.toContain('x-dev-user');

    const { app } = createTestApp();
    const response = await app.request('/api/v1/me', { headers: { Origin: TEST_WEB_ORIGIN } });
    expect(response.headers.get('access-control-expose-headers')?.toLowerCase()).toContain(
      'www-authenticate',
    );
  });

  it('keeps idempotency keys apart per signed-in user', async () => {
    const { app } = createTestApp();
    let runs = 0;
    app.post('/api/v1/test/count', (c) => {
      runs += 1;
      return c.json({ runs, userId: actorOf(c).userId }, 201);
    });
    const key = randomUUID();
    const post = (name: string) =>
      app.request('/api/v1/test/count', {
        method: 'POST',
        headers: { ...signedInAs(name), 'Idempotency-Key': key },
      });

    const ada = await post('ada');
    const grace = await post('grace');
    const adaAgain = await post('ada');

    expect(runs).toBe(2);
    expect(adaAgain.headers.get('idempotent-replayed')).toBe('true');
    expect(await adaAgain.json()).toEqual(await ada.json());
    expect(((await grace.json()) as { runs: number }).runs).toBe(2);
  });

  it('refuses a signed-out write before it can claim an idempotency key', async () => {
    const { app } = createTestApp();
    let runs = 0;
    app.post('/api/v1/test/count', (c) => {
      runs += 1;
      return c.json({ runs }, 201);
    });

    const response = await app.request('/api/v1/test/count', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomUUID() },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('idempotent-replayed')).toBeNull();
    expect(runs).toBe(0);
  });
});
