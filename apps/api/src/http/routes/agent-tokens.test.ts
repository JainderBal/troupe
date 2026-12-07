import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import type { Problem } from '../problem.js';

interface AgentTokenBody {
  id: string;
  name: string;
  prefix: string;
  project: { id: string; title: string } | null;
  status: 'active' | 'expired';
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}

interface IssuedBody {
  token: AgentTokenBody;
  secret: string;
}

function setup() {
  const testApp = createTestApp();
  const call = (
    method: string,
    path: string,
    name: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    testApp.app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const issue = async (name: string, body: unknown) => {
    const response = await call('POST', '/api/v1/me/tokens', name, body);
    expect(response.status).toBe(201);
    return (await response.json()) as IssuedBody;
  };
  const list = async (name: string) => {
    const response = await call('GET', '/api/v1/me/tokens', name);
    expect(response.status).toBe(200);
    return (await response.json()) as { items: AgentTokenBody[] };
  };
  return { ...testApp, call, issue, list };
}

async function problemOf(response: Response): Promise<Problem> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}

describe('agent token routes', () => {
  it('makes a token, shows its secret this once, and lists it without it', async () => {
    const { call, list, clock } = setup();

    const created = await call('POST', '/api/v1/me/tokens', 'ada', {
      name: '  Studio MacBook ',
      expiresInDays: 30,
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const { token, secret } = (await created.json()) as IssuedBody;
    expect(secret).toMatch(/^trp_[a-z2-7]{8}_[a-z2-7]{32}$/);
    expect(token).toEqual({
      id: expect.any(String) as string,
      name: 'Studio MacBook',
      prefix: secret.slice(0, 12),
      project: null,
      status: 'active',
      createdAt: '2026-02-01T10:00:00.000Z',
      expiresAt: '2026-03-03T10:00:00.000Z',
      lastUsedAt: null,
    });

    const listed = await call('GET', '/api/v1/me/tokens', 'ada');
    expect(await listed.clone().text()).not.toContain(secret.slice(12));
    expect(((await listed.json()) as { items: unknown[] }).items).toEqual([token]);
    expect((await list('grace')).items).toEqual([]);

    clock.advance({ days: 30 });
    expect((await list('ada')).items).toEqual([{ ...token, status: 'expired' }]);
  });

  it('limits a token to one of your projects, and refuses one you are not in', async () => {
    const { call, issue } = setup();
    const created = await call('POST', '/api/v1/projects', 'ada', { title: 'Spring launch' });
    const { id: projectId } = (await created.json()) as { id: string };

    const { token } = await issue('ada', { name: 'Launch edits', projectId, expiresInDays: null });
    expect(token.project).toEqual({ id: projectId, title: 'Spring launch' });
    expect(token.expiresAt).toBeNull();

    const outsider = await call('POST', '/api/v1/me/tokens', 'linus', { name: 'Mine', projectId });
    expect(outsider.status).toBe(404);
    expect((await problemOf(outsider)).code).toBe('project_not_found');
  });

  it("revokes a token, which leaves the list, and answers someone else's as not found", async () => {
    const { call, issue, list } = setup();
    const { token } = await issue('ada', { name: 'Studio MacBook' });

    const byGrace = await call('DELETE', `/api/v1/me/tokens/${token.id}`, 'grace');
    expect(byGrace.status).toBe(404);
    expect((await problemOf(byGrace)).code).toBe('token_not_found');

    expect((await call('DELETE', `/api/v1/me/tokens/${token.id}`, 'ada')).status).toBe(204);
    expect((await list('ada')).items).toEqual([]);
    const again = await call('DELETE', `/api/v1/me/tokens/${token.id}`, 'ada');
    expect(again.status).toBe(404);
    expect((await call('DELETE', '/api/v1/me/tokens/nope', 'ada')).status).toBe(400);
    expect((await call('DELETE', `/api/v1/me/tokens/${randomUUID()}`, 'ada')).status).toBe(404);
  });

  it('refuses a name or lifetime out of bounds with 422, and a malformed request with 400', async () => {
    const { call, list } = setup();
    const post = (body: unknown) => call('POST', '/api/v1/me/tokens', 'ada', body);

    const invalid = await post({ name: ' ', expiresInDays: 366 });
    expect(invalid.status).toBe(422);
    expect(await problemOf(invalid)).toMatchObject({
      code: 'token_invalid',
      errors: [
        { path: 'name', code: 'name_required' },
        { path: 'expiresInDays', code: 'expiry_out_of_range' },
      ],
    });
    for (const body of [
      {},
      { name: 'Studio', expiresInDays: 1.5 },
      { name: 'Studio', projectId: 'nope' },
      { name: 'Studio', scopes: ['all'] },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect((await list('ada')).items).toEqual([]);
  });

  it('never replays a secret: a retry with the same key is refused, and makes nothing', async () => {
    const { call, list } = setup();
    const key = { 'Idempotency-Key': randomUUID() };
    const body = { name: 'Studio MacBook' };

    const first = await call('POST', '/api/v1/me/tokens', 'ada', body, key);
    expect(first.status).toBe(201);
    const { secret } = (await first.json()) as IssuedBody;

    const retry = await call('POST', '/api/v1/me/tokens', 'ada', body, key);
    expect(retry.status).toBe(409);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    const text = await retry.clone().text();
    expect(text).not.toContain(secret.slice(12));
    expect((await problemOf(retry)).code).toBe('idempotency_response_not_kept');
    expect((await list('ada')).items).toHaveLength(1);
  });

  it('refuses the token itself here: it works only for Claude Code, at /mcp', async () => {
    const { app, issue } = setup();
    const { secret } = await issue('ada', { name: 'Studio MacBook' });

    const response = await app.request('/api/v1/me/tokens', {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="troupe", error="invalid_token"',
    );
    expect((await problemOf(response)).code).toBe('agent_token_not_accepted');
  });
});
