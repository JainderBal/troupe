import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentTokenText, base32 } from '../../domain/agent-tokens.js';
import { MemoryRateLimitStore } from '../../infra/memory-rate-limit-store.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import type { Problem } from '../problem.js';
import { requireAgentToken } from './agent-token.js';
import { actorOf } from './authentication.js';

/** A path of its own, so the middleware is tested apart from the real endpoint behind it (#27). */
const DOOR = '/test/agent-door';

/** The test app with a stand-in behind the door that answers with the actor, two calls a minute. */
function setup() {
  const testApp = createTestApp();
  const { app, clock, projects } = testApp;
  app.use(
    DOOR,
    requireAgentToken(projects.agentTokens, {
      store: new MemoryRateLimitStore(),
      clock,
      limit: 2,
      windowMs: 60_000,
    }),
  );
  app.post(DOOR, (c) => c.json(actorOf(c)));

  const issue = async (name: string, body: Record<string, unknown> = {}) => {
    const response = await app.request('/api/v1/me/tokens', {
      method: 'POST',
      headers: { ...signedInAs(name), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Studio MacBook', ...body }),
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { token: { id: string }; secret: string };
  };
  const idOf = async (name: string) =>
    (
      (await (await app.request('/api/v1/me', { headers: signedInAs(name) })).json()) as {
        id: string;
      }
    ).id;
  const mcp = (headers: Record<string, string>) => app.request(DOOR, { method: 'POST', headers });
  const bearer = (secret: string) => ({ Authorization: `Bearer ${secret}` });
  return { ...testApp, issue, idOf, mcp, bearer };
}

async function refusal(response: Response): Promise<Problem> {
  expect(response.status).toBe(401);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('requireAgentToken', () => {
  it('lets a call with a token through as its person, through Claude Code', async () => {
    const { issue, idOf, mcp, bearer, logger } = setup();
    const { token, secret } = await issue('ada');

    const response = await mcp(bearer(secret));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: await idOf('ada'), via: 'claude_code' });
    const access = logger.entries.find(
      ({ message, fields }) => message === 'request' && fields.path === DOOR,
    );
    expect(access?.fields).toMatchObject({ status: 200, tokenId: token.id });
  });

  it("keeps a token limited to a project to it, as the actor's", async () => {
    const { app, issue, mcp, bearer } = setup();
    const created = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { ...signedInAs('ada'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Spring launch' }),
    });
    const { id: projectId } = (await created.json()) as { id: string };
    const { secret } = await issue('ada', { projectId });

    expect(await (await mcp(bearer(secret))).json()).toMatchObject({ projectId });
  });

  it('refuses a call with no token, or with a web session only, without an error code', async () => {
    const { mcp } = setup();
    for (const headers of [{}, signedInAs('ada'), { Authorization: ' ' }]) {
      const response = await mcp(headers);
      expect((await refusal(response)).code).toBe('agent_token_missing');
      expect(response.headers.get('www-authenticate')).toBe('Bearer realm="troupe"');
    }
  });

  it('refuses a token Troupe does not know, or one that is not a token', async () => {
    const { mcp, bearer } = setup();
    const unknown = agentTokenText(base32(randomBytes(5)), base32(randomBytes(20)));
    for (const headers of [
      bearer(unknown),
      bearer('not-a-token'),
      { Authorization: `Basic ${unknown}` },
    ]) {
      const response = await mcp(headers);
      expect((await refusal(response)).code).toBe('agent_token_invalid');
      expect(response.headers.get('www-authenticate')).toBe(
        'Bearer realm="troupe", error="invalid_token"',
      );
    }
  });

  it('refuses a token that expired or was revoked, and one of a deleted account', async () => {
    const { app, clock, identity, issue, mcp, bearer } = setup();
    const expiring = await issue('ada', { expiresInDays: 1 });
    const revoked = await issue('ada');
    const graces = await issue('grace');
    clock.advance({ days: 1 });
    const revoke = await app.request(`/api/v1/me/tokens/${revoked.token.id}`, {
      method: 'DELETE',
      headers: signedInAs('ada'),
    });
    expect(revoke.status).toBe(204);
    await identity.users.anonymize('dev_grace', {
      id: '00000000-0000-7000-8000-0000000000ff',
      timezone: 'UTC',
      at: clock.now(),
    });

    expect((await refusal(await mcp(bearer(expiring.secret)))).code).toBe('agent_token_expired');
    expect((await refusal(await mcp(bearer(revoked.secret)))).code).toBe('agent_token_revoked');
    expect((await refusal(await mcp(bearer(graces.secret)))).code).toBe('account_deleted');
  });

  it('limits each token on its own', async () => {
    const { clock, issue, mcp, bearer } = setup();
    const [first, second] = [await issue('ada'), await issue('ada')];

    expect((await mcp(bearer(first.secret))).status).toBe(200);
    const last = await mcp(bearer(first.secret));
    expect(last.status).toBe(200);
    expect(last.headers.get('ratelimit-remaining')).toBe('0');
    const limited = await mcp(bearer(first.secret));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect((await mcp(bearer(second.secret))).status).toBe(200);

    clock.advance({ minutes: 1 });
    expect((await mcp(bearer(first.secret))).status).toBe(200);
  });
});
