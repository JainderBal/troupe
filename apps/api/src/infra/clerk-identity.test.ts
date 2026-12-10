import { generateKeyPairSync, type KeyObject, randomUUID, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ExternalService } from '../domain/errors.js';
import { CLERK_UPDATED_AT, clerkUser } from '../testing/clerk.js';
import { bearerToken, ClerkIdentityProvider, type ClerkIdentityOptions } from './clerk-identity.js';

const WEB_ORIGIN = 'https://app.troupe.test';
/** The `cat` header Clerk puts on session tokens; its SDK refuses tokens of other categories. */
const SESSION_TOKEN_CATEGORY = 'cl_B7d4PD111AAA';

interface SigningKey {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

/** A fresh RSA key pair, made for this test run: no key material lives in the repository. */
function signingKey(): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid: `ins_${randomUUID()}`, privateKey, publicKey };
}

const instanceKey = signingKey();

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

interface TokenOptions {
  readonly key?: SigningKey;
  readonly header?: Record<string, unknown>;
  readonly claims?: Record<string, unknown>;
}

/** A session token shaped like Clerk's, signed with `key` (the instance key by default). */
function sessionToken(sub: string, options: TokenOptions = {}): string {
  const key = options.key ?? instanceKey;
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    kid: key.kid,
    cat: SESSION_TOKEN_CATEGORY,
    ...options.header,
  };
  const claims = {
    sub,
    azp: WEB_ORIGIN,
    iss: 'https://clerk.troupe.test',
    sid: `sess_${randomUUID()}`,
    iat: now - 5,
    nbf: now - 10,
    exp: now + 60,
    v: 2,
    sts: 'active',
    ...options.claims,
  };
  const input = `${encode(header)}.${encode(claims)}`;
  const signature = sign('RSA-SHA256', Buffer.from(input), key.privateKey);
  return `${input}.${signature.toString('base64url')}`;
}

/** A made-up secret key per provider, so the SDK's per-key JWKS cache starts empty. */
function secretKey(): string {
  return `sk_test_${randomUUID().replaceAll('-', '')}`;
}

function headers(values: Record<string, string> = {}): Headers {
  return new Headers(values);
}

function bearer(token: string): Headers {
  return headers({ Authorization: `Bearer ${token}` });
}

interface SeenRequest {
  readonly method?: string;
  readonly path: string;
  readonly authorization: string | undefined;
}

/**
 * The Backend API endpoints Troupe calls: the signing keys, and a user by id, to read or delete.
 */
class FakeClerk {
  readonly seen: SeenRequest[] = [];
  readonly users = new Map<string, unknown>();
  jwksStatus = 200;
  userStatus = 200;
  /** Leaves user requests unanswered, to test the timeout. */
  hang = false;
  readonly #server: Server;
  #url = '';

  constructor() {
    this.#server = createServer((request, response) => {
      this.#handle(request, response);
    });
  }

  get url(): string {
    return this.#url;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    const { port } = this.#server.address() as AddressInfo;
    this.#url = `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  reset(): void {
    this.seen.length = 0;
    this.users.clear();
    this.jwksStatus = 200;
    this.userStatus = 200;
    this.hang = false;
  }

  #handle(request: IncomingMessage, response: ServerResponse): void {
    const path = request.url ?? '';
    const { method } = request;
    this.seen.push({
      ...(method === 'GET' ? {} : { method }),
      path,
      authorization: request.headers.authorization,
    });
    if (path === '/v1/jwks') {
      if (this.jwksStatus !== 200) return json(response, this.jwksStatus, { errors: [] });
      const jwk = instanceKey.publicKey.export({ format: 'jwk' });
      return json(response, 200, {
        keys: [{ ...jwk, kid: instanceKey.kid, alg: 'RS256', use: 'sig' }],
      });
    }
    const userId = /^\/v1\/users\/(?<id>[^/]+)$/.exec(path)?.groups?.id;
    if (userId !== undefined) {
      if (this.hang) return;
      if (this.userStatus !== 200) return json(response, this.userStatus, { errors: [] });
      const id = decodeURIComponent(userId);
      const user = this.users.get(id);
      if (user === undefined) return json(response, 404, { errors: [] });
      if (method === 'DELETE') {
        this.users.delete(id);
        return json(response, 200, { id, object: 'user', deleted: true });
      }
      return json(response, 200, user);
    }
    json(response, 404, { errors: [] });
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

describe('bearerToken', () => {
  it('reads the token after Bearer, in any case, and tells a missing header from a bad one', () => {
    expect(bearerToken(headers({ Authorization: 'Bearer abc.def.ghi' }))).toBe('abc.def.ghi');
    expect(bearerToken(headers({ Authorization: 'bearer  abc' }))).toBe('abc');
    expect(bearerToken(headers())).toBeUndefined();
    expect(bearerToken(headers({ Authorization: '  ' }))).toBeUndefined();
    expect(bearerToken(headers({ Authorization: 'Basic YWRhOnB3' }))).toBeNull();
    expect(bearerToken(headers({ Authorization: 'Bearer' }))).toBeNull();
    expect(bearerToken(headers({ Authorization: 'Bearer a b' }))).toBeNull();
  });
});

describe('ClerkIdentityProvider', () => {
  const clerk = new FakeClerk();

  beforeAll(() => clerk.start());
  afterAll(() => clerk.stop());
  beforeEach(() => {
    clerk.reset();
  });

  function provider(options: Partial<ClerkIdentityOptions> = {}): ClerkIdentityProvider {
    return new ClerkIdentityProvider({
      secretKey: secretKey(),
      authorizedParties: [WEB_ORIGIN],
      apiUrl: clerk.url,
      ...options,
    });
  }

  describe('verify', () => {
    it('accepts a session signed with the instance key, fetching the keys once', async () => {
      const key = secretKey();
      const clerkProvider = provider({ secretKey: key });

      expect(await clerkProvider.verify(bearer(sessionToken('user_ada')))).toEqual({
        ok: true,
        externalUserId: 'user_ada',
      });
      expect(await clerkProvider.verify(bearer(sessionToken('user_grace')))).toEqual({
        ok: true,
        externalUserId: 'user_grace',
      });
      expect(clerk.seen).toEqual([{ path: '/v1/jwks', authorization: `Bearer ${key}` }]);
    });

    it('checks sessions against the configured public key without calling Clerk', async () => {
      const pem = instanceKey.publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const clerkProvider = provider({ jwtKey: pem });

      expect(await clerkProvider.verify(bearer(sessionToken('user_ada')))).toEqual({
        ok: true,
        externalUserId: 'user_ada',
      });
      const forged = sessionToken('user_ada', { key: signingKey() });
      expect(await clerkProvider.verify(bearer(forged))).toEqual({ ok: false, reason: 'invalid' });
      expect(clerk.seen).toEqual([]);
    });

    it('reports a request without a session as missing', async () => {
      expect(await provider().verify(headers())).toEqual({ ok: false, reason: 'missing' });
      expect(clerk.seen).toEqual([]);
    });

    it('reports an expired session as expired', async () => {
      const token = sessionToken('user_ada', {
        claims: { exp: Math.floor(Date.now() / 1000) - 60 },
      });
      expect(await provider().verify(bearer(token))).toEqual({ ok: false, reason: 'expired' });
    });

    it.each([
      ['another authorization scheme', () => headers({ Authorization: 'Basic YWRhOnB3' })],
      ['a token that is not a JWT', () => bearer('not-a-jwt')],
      [
        'a signature by another key',
        () => bearer(sessionToken('user_ada', { key: { ...signingKey(), kid: instanceKey.kid } })),
      ],
      [
        'a key id the instance does not have',
        () => bearer(sessionToken('user_ada', { key: signingKey() })),
      ],
      [
        'another origin',
        () => bearer(sessionToken('user_ada', { claims: { azp: 'https://evil.test' } })),
      ],
      ['no origin', () => bearer(sessionToken('user_ada', { claims: { azp: undefined } }))],
      [
        'a session that is not active yet',
        () =>
          bearer(
            sessionToken('user_ada', { claims: { nbf: Math.floor(Date.now() / 1000) + 120 } }),
          ),
      ],
      [
        'a session with pending tasks',
        () => bearer(sessionToken('user_ada', { claims: { sts: 'pending' } })),
      ],
      [
        'a token of another category',
        () => bearer(sessionToken('user_ada', { header: { cat: 'cl_B7d4PD333AAA' } })),
      ],
      ['an unsigned token', () => bearer(sessionToken('user_ada', { header: { alg: 'none' } }))],
    ])('refuses %s as invalid', async (_case, request) => {
      expect(await provider().verify(request())).toEqual({ ok: false, reason: 'invalid' });
    });

    it(
      'fails with ExternalService when Clerk cannot send its keys',
      { timeout: 20_000 },
      async () => {
        clerk.jwksStatus = 500;
        const error = await provider()
          .verify(bearer(sessionToken('user_ada')))
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ExternalService);
        expect(error).toMatchObject({ code: 'clerk_unavailable', service: 'clerk' });
      },
    );
  });

  describe('deleteUser (#58)', () => {
    it('deletes the user with the secret key, and is done if Clerk no longer knows them', async () => {
      const key = secretKey();
      clerk.users.set('user_ada', clerkUser('user_ada'));

      await provider({ secretKey: key }).deleteUser('user_ada');
      await provider({ secretKey: key }).deleteUser('user_ada');

      expect(clerk.users.has('user_ada')).toBe(false);
      expect(clerk.seen).toEqual([
        { method: 'DELETE', path: '/v1/users/user_ada', authorization: `Bearer ${key}` },
        { method: 'DELETE', path: '/v1/users/user_ada', authorization: `Bearer ${key}` },
      ]);
    });

    it('fails with ExternalService when Clerk errors or is down, so the job tries again', async () => {
      clerk.users.set('user_ada', clerkUser('user_ada'));
      clerk.userStatus = 500;

      const error = await provider()
        .deleteUser('user_ada')
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ExternalService);
      expect(error).toMatchObject({ code: 'clerk_unavailable', service: 'clerk' });
      expect(clerk.users.has('user_ada')).toBe(true);

      await expect(
        provider({ apiUrl: 'http://127.0.0.1:1' }).deleteUser('user_ada'),
      ).rejects.toMatchObject({ code: 'clerk_unavailable' });
    });
  });

  describe('fetchUser', () => {
    it("maps the user's primary email, names and uploaded picture, sending the secret key", async () => {
      const key = secretKey();
      clerk.users.set('user_ada', clerkUser('user_ada'));

      expect(await provider({ secretKey: key }).fetchUser('user_ada')).toEqual({
        externalUserId: 'user_ada',
        email: 'ada@example.com',
        emailVerified: true,
        firstName: 'Ada',
        lastName: 'Lovelace',
        username: 'ada',
        avatarUrl: 'https://img.clerk.test/ada.png',
        updatedAt: new Date(CLERK_UPDATED_AT),
      });
      expect(clerk.seen).toEqual([{ path: '/v1/users/user_ada', authorization: `Bearer ${key}` }]);
    });

    it('leaves out an unverified address flag, a missing address and a generated picture', async () => {
      clerk.users.set(
        'user_new',
        clerkUser('user_new', {
          first_name: null,
          last_name: null,
          username: null,
          has_image: false,
          email_addresses: [
            {
              id: 'idn_primary',
              email_address: 'new@example.com',
              verification: { status: 'unverified' },
            },
          ],
        }),
      );
      clerk.users.set(
        'user_phone',
        clerkUser('user_phone', { primary_email_address_id: null, email_addresses: [] }),
      );

      expect(await provider().fetchUser('user_new')).toMatchObject({
        email: 'new@example.com',
        emailVerified: false,
        firstName: null,
        lastName: null,
        username: null,
        avatarUrl: null,
      });
      expect(await provider().fetchUser('user_phone')).toMatchObject({
        email: null,
        emailVerified: false,
      });
    });

    it('returns null for a user Clerk does not know', async () => {
      expect(await provider().fetchUser('user_gone')).toBeNull();
    });

    it('fails with ExternalService when Clerk errors, answers nonsense, hangs or is down', async () => {
      clerk.users.set('user_ada', clerkUser('user_ada'));

      clerk.userStatus = 503;
      await expect(provider().fetchUser('user_ada')).rejects.toMatchObject({
        code: 'clerk_unavailable',
      });

      clerk.userStatus = 200;
      clerk.users.set('user_odd', { id: 'user_odd', email_addresses: 'none' });
      await expect(provider().fetchUser('user_odd')).rejects.toMatchObject({
        code: 'clerk_bad_response',
      });
      clerk.users.set('user_other', clerkUser('user_someone_else'));
      await expect(provider().fetchUser('user_other')).rejects.toMatchObject({
        code: 'clerk_bad_response',
      });

      clerk.hang = true;
      await expect(provider({ timeoutMs: 50 }).fetchUser('user_ada')).rejects.toBeInstanceOf(
        ExternalService,
      );

      const closed = new FakeClerk();
      await closed.start();
      await closed.stop();
      await expect(provider({ apiUrl: closed.url }).fetchUser('user_ada')).rejects.toMatchObject({
        code: 'clerk_unavailable',
      });
    });
  });
});
