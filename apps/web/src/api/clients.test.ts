import { describe, expect, it } from 'vitest';
import { clerkClient, devClient } from './clients';
import { createDevUsers } from './dev-users';

const API = 'http://api.test';

/** A fetch that answers meta and keeps each request it was sent. */
function recorder() {
  const sent: Request[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return Promise.resolve(
      Response.json({ name: 'troupe-api', apiVersion: 'v1', signIn: { mode: 'dev' } }),
    );
  };
  return { sent, fetch };
}

describe('development sign-in', () => {
  it('sends this tab’s person as X-Dev-User, as they are when each request goes', async () => {
    const users = createDevUsers(null, null);
    const { sent, fetch } = recorder();
    const client = devClient(API, users, fetch);

    await client.GET('/api/v1/meta');
    users.signInAs('maya');
    await client.GET('/api/v1/meta');
    users.signInAs('theo');
    await client.GET('/api/v1/meta');

    expect(sent.map((r) => r.headers.get('x-dev-user'))).toEqual([null, 'maya', 'theo']);
    expect(sent.every((r) => !r.headers.has('authorization'))).toBe(true);
    expect(sent[0]!.url).toBe(`${API}/api/v1/meta`);
  });
});

describe('Clerk', () => {
  it('sends the session token as a Bearer token, and nothing when signed out', async () => {
    let token: string | null = 'token-one';
    const { sent, fetch } = recorder();
    const client = clerkClient(API, () => Promise.resolve(token), fetch);

    await client.GET('/api/v1/meta');
    token = 'token-two';
    await client.GET('/api/v1/meta');
    token = null;
    await client.GET('/api/v1/meta');

    expect(sent.map((r) => r.headers.get('authorization'))).toEqual([
      'Bearer token-one',
      'Bearer token-two',
      null,
    ]);
    expect(sent.every((r) => !r.headers.has('x-dev-user'))).toBe(true);
  });

  it('sends nothing before Clerk has a session at all', async () => {
    const { sent, fetch } = recorder();
    await clerkClient(API, () => null, fetch).GET('/api/v1/meta');
    expect(sent[0]!.headers.has('authorization')).toBe(false);
  });
});
