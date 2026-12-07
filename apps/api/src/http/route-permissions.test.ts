import { describe, expect, it } from 'vitest';
import { createTestApp } from '../testing/http.js';
import { signedInAs } from '../testing/identity.js';
import { isPublicApiPath } from './middleware/authentication.js';
import { openApiDocument } from './openapi.js';

/**
 * The route permission matrix: every operation in the OpenAPI document is either public (it says
 * `security: []`) or needs a signed-in user, and the server agrees with the document. New routes
 * join the matrix by being registered; nothing here lists them.
 */

const METHODS = ['get', 'put', 'post', 'patch', 'delete'] as const;
/** A well-formed value for every path parameter: real ids are UUIDs. */
const PARAMETER = '00000000-0000-7000-8000-00000000abcd';

interface Operation {
  readonly method: (typeof METHODS)[number];
  readonly path: string;
  readonly public: boolean;
}

function operations(): Operation[] {
  const { app } = createTestApp();
  const document = openApiDocument(app);
  return Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      if (operation === undefined) return [];
      return [
        {
          method,
          path,
          public: Array.isArray(operation.security) && operation.security.length === 0,
        },
      ];
    }),
  );
}

function request(operation: Operation, headers: Record<string, string> = {}): Request {
  const url = `http://troupe.test${operation.path.replace(/\{[^}]+\}/g, PARAMETER)}`;
  const writes = operation.method !== 'get' && operation.method !== 'delete';
  return new Request(url, {
    method: operation.method.toUpperCase(),
    headers: {
      ...headers,
      'If-Match': '"1"',
      ...(writes ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(writes ? { body: '{}' } : {}),
  });
}

const all = operations();
const signedIn = all.filter((operation) => !operation.public);
const label = (operation: Operation) => `${operation.method.toUpperCase()} ${operation.path}`;

describe('route permissions', () => {
  it('finds the operations, and some of them need a signed-in user', () => {
    expect(all.length).toBeGreaterThan(0);
    expect(signedIn.map(label)).toContain('GET /api/v1/me');
  });

  it.each(all.map((operation) => [label(operation), operation] as const))(
    '%s is documented as public exactly when the server lets signed-out callers in',
    (_label, operation) => {
      // Sign-in is enforced on /api/v1, outside its public paths; health checks and the
      // development routes live elsewhere.
      const open = !operation.path.startsWith('/api/v1/') || isPublicApiPath(operation.path);
      expect(operation.public).toBe(open);
    },
  );

  it.each(signedIn.map((operation) => [label(operation), operation] as const))(
    '%s refuses a signed-out request, and lets a signed-in one past sign-in',
    async (_label, operation) => {
      const { app } = createTestApp();

      const signedOut = await app.request(request(operation));
      expect(signedOut.status).toBe(401);
      expect(signedOut.headers.get('www-authenticate')).toBe('Bearer realm="troupe"');

      const withUser = await app.request(request(operation, signedInAs('ada')));
      expect(withUser.status).not.toBe(401);
    },
  );
});
