import { describe, expect, it } from 'vitest';
import { DEV_USER_HEADER } from '../ports/identity.js';
import { DevIdentityProvider } from './dev-identity.js';

const provider = new DevIdentityProvider();

function as(value: string): Headers {
  return new Headers({ [DEV_USER_HEADER]: value });
}

describe('DevIdentityProvider', () => {
  it('signs the request in as the named development user', async () => {
    expect(await provider.verify(as('ada'))).toEqual({ ok: true, externalUserId: 'dev_ada' });
    expect(await provider.verify(as(' grace.h-1 '))).toEqual({
      ok: true,
      externalUserId: 'dev_grace.h-1',
    });
  });

  it('tells a missing header from a malformed one', async () => {
    expect(await provider.verify(new Headers())).toEqual({ ok: false, reason: 'missing' });
    expect(await provider.verify(as(''))).toEqual({ ok: false, reason: 'missing' });
    for (const value of ['Ada', '-ada', 'ada lovelace', 'a'.repeat(65), 'ada@example.com']) {
      expect(await provider.verify(as(value)), value).toEqual({ ok: false, reason: 'invalid' });
    }
  });

  it('describes a development user with a verified local address', async () => {
    expect(await provider.fetchUser('dev_ada')).toEqual({
      externalUserId: 'dev_ada',
      email: 'ada@dev.troupe.localhost',
      emailVerified: true,
      firstName: null,
      lastName: null,
      username: 'ada',
      avatarUrl: null,
      updatedAt: null,
    });
    expect(await provider.fetchUser('user_ada')).toBeNull();
    expect(await provider.fetchUser('dev_Not Valid')).toBeNull();
  });
});
