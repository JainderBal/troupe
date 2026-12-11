import { createRoute, z } from '@hono/zod-openapi';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  Conflict,
  ExternalService,
  Forbidden,
  Gone,
  InvalidState,
  NotFound,
  PreconditionFailed,
  Quota,
  RateLimited,
  type DomainError,
  Unauthenticated,
  Unavailable,
  Validation,
} from '../domain/errors.js';
import { createTestApp, TEST_WEB_ORIGIN } from '../testing/http.js';
import { signedInAs } from '../testing/identity.js';
import { DOCS_PATH, OPENAPI_PATH } from './openapi.js';
import type { HttpSettings } from './types.js';

const WEB_ORIGIN = TEST_WEB_ORIGIN;

function setup(overrides: Partial<HttpSettings> = {}) {
  const { app, logger, clock } = createTestApp({ settings: overrides });

  const errors: Record<string, () => DomainError> = {
    not_found: () => new NotFound('project_not_found', 'Project not found'),
    forbidden: () => new Forbidden('not_owner', 'Only owners can do this'),
    unauthenticated: () => new Unauthenticated('no_session', 'Sign in first'),
    validation: () =>
      new Validation('invalid_split', 'The split is not valid.', [
        { path: 'shares.0.bps', message: 'Too big' },
      ]),
    conflict: () => new Conflict('handle_taken', 'That handle is taken'),
    invalid_state: () => new InvalidState('project_done', 'The project is done'),
    gone: () => new Gone('invitation_expired', 'The invitation expired'),
    precondition_failed: () =>
      new PreconditionFailed('stale_version', 'Reload and try again', {
        details: { currentVersion: 4 },
      }),
    rate_limited: () => new RateLimited('rate_limited', 'Slow down', 42),
    quota: () => new Quota('brief_quota', 'Daily limit reached', 3600),
    external_service: () => new ExternalService('stripe', 'stripe_down', 'Stripe did not answer'),
    unavailable: () => new Unavailable('storage_not_configured', 'No file storage is set up'),
  };
  app.get('/api/test/throw/:kind', (c) => {
    const make = errors[c.req.param('kind')];
    if (!make) throw new Error('boom: secret internals');
    throw make();
  });
  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/test/echo',
      request: {
        query: z.object({ limit: z.coerce.number().int().max(100).optional() }),
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z.object({
                title: z.string().min(1),
                shares: z.array(z.object({ bps: z.number() })),
              }),
            },
          },
        },
      },
      responses: { 200: { description: 'echo' } },
    }),
    (c) => c.json(c.req.valid('json'), 200),
  );
  return { app, logger, clock };
}

async function problemOf(response: Response) {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Record<string, unknown>;
}

describe('createApp', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('serves the meta route with a request id and secure headers', async () => {
    const response = await ctx.app.request('/api/v1/meta');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      name: 'troupe-api',
      apiVersion: 'v1',
      signIn: { mode: 'dev' },
    });
    expect(response.headers.get('x-request-id')).toBe('00000000-0000-7000-8000-000000000001');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('ratelimit-limit')).toBe('100');
  });

  it('tells the web app how people sign in, with Clerk’s publishable key in Clerk mode (#155)', async () => {
    const publishableKey = `pk_test_${'a'.repeat(22)}`;
    const clerk = setup({ signIn: { mode: 'clerk', publishableKey } });

    const response = await clerk.app.request('/api/v1/meta');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      name: 'troupe-api',
      apiVersion: 'v1',
      signIn: { mode: 'clerk', publishableKey },
    });
  });

  it('keeps browsers to HTTPS for a year, and lets nothing in an answer run (#57)', async () => {
    for (const path of [
      '/api/v1/meta',
      '/api/v1/me',
      '/api/v1/nowhere',
      OPENAPI_PATH,
      '/healthz',
    ]) {
      const response = await ctx.app.request(path);
      expect(response.headers.get('strict-transport-security'), path).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(response.headers.get('content-security-policy'), path).toBe(
        "default-src 'none'; frame-ancestors 'none'; sandbox",
      );
      expect(response.headers.get('referrer-policy'), path).toBe('no-referrer');
    }
    // The API's reference is a page, and loads its viewer.
    const docs = await ctx.app.request(DOCS_PATH);
    expect(docs.status).toBe(200);
    expect(docs.headers.get('content-security-policy')).toBeNull();
    expect(docs.headers.get('x-frame-options')).toBe('DENY');
  });

  it('keeps a well-formed incoming request id and replaces a bad one', async () => {
    const kept = await ctx.app.request('/api/v1/meta', {
      headers: { 'X-Request-Id': 'edge-req-12345' },
    });
    expect(kept.headers.get('x-request-id')).toBe('edge-req-12345');
    const replaced = await ctx.app.request('/api/v1/meta', {
      headers: { 'X-Request-Id': 'bad id with spaces' },
    });
    expect(replaced.headers.get('x-request-id')).toMatch(/^00000000-/);
  });

  it('writes one access log line per request without the query string', async () => {
    await ctx.app.request('/api/v1/meta?ticket=secret-ticket');
    const line = ctx.logger.find('request');
    expect(line?.fields).toMatchObject({ method: 'GET', path: '/api/v1/meta', status: 200 });
    expect(JSON.stringify(ctx.logger.entries)).not.toContain('secret-ticket');
  });

  it('maps a thrown NotFound to a 404 problem carrying the request id', async () => {
    const response = await ctx.app.request('/api/test/throw/not_found', {
      headers: { 'X-Request-Id': 'trace-abcdef12' },
    });
    expect(response.status).toBe(404);
    expect(await problemOf(response)).toEqual({
      type: 'urn:troupe:problem:not_found',
      title: 'Not found',
      status: 404,
      detail: 'Project not found',
      code: 'project_not_found',
      requestId: 'trace-abcdef12',
    });
  });

  it.each([
    ['forbidden', 403],
    ['unauthenticated', 401],
    ['validation', 422],
    ['conflict', 409],
    ['invalid_state', 409],
    ['gone', 410],
    ['precondition_failed', 412],
    ['rate_limited', 429],
    ['quota', 429],
    ['external_service', 502],
    ['unavailable', 503],
  ])('maps %s to %i', async (kind, status) => {
    const response = await ctx.app.request(`/api/test/throw/${kind}`);
    expect(response.status).toBe(status);
    const problem = await problemOf(response);
    expect(problem.type).toBe(`urn:troupe:problem:${kind}`);
    expect(problem.status).toBe(status);
  });

  it('includes field errors, safe details and retry hints', async () => {
    const validation = await problemOf(await ctx.app.request('/api/test/throw/validation'));
    expect(validation.errors).toEqual([{ path: 'shares.0.bps', message: 'Too big' }]);

    const stale = await problemOf(await ctx.app.request('/api/test/throw/precondition_failed'));
    expect(stale.details).toEqual({ currentVersion: 4 });

    const limited = await ctx.app.request('/api/test/throw/rate_limited');
    expect(limited.headers.get('retry-after')).toBe('42');
    const quota = await ctx.app.request('/api/test/throw/quota');
    expect(quota.headers.get('retry-after')).toBe('3600');

    await ctx.app.request('/api/test/throw/external_service');
    expect(
      ctx.logger.entries.find((e) => e.level === 'warn' && e.message === 'domain error')?.fields,
    ).toMatchObject({ code: 'stripe_down', status: 502, detail: 'Stripe did not answer' });
  });

  it("logs a caller's mistake without its detail, which can repeat what they sent", async () => {
    await ctx.app.request('/api/test/throw/validation');

    const logged = ctx.logger.entries.find((e) => e.message === 'domain error');
    expect(logged?.level).toBe('debug');
    expect(logged?.fields).not.toHaveProperty('detail');
  });

  it('returns 400 with every failing field path for request-shape errors', async () => {
    const response = await ctx.app.request('/api/test/echo?limit=500', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '', shares: [{ bps: 'x' }] }),
    });
    expect(response.status).toBe(400);
    const problem = await problemOf(response);
    expect(problem.code).toBe('invalid_request');
    const paths = (problem.errors as { path: string }[]).map((e) => e.path);
    expect(paths).toContain('query.limit');

    const bodyResponse = await ctx.app.request('/api/test/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '', shares: [{ bps: 'x' }] }),
    });
    const bodyPaths = ((await problemOf(bodyResponse)).errors as { path: string }[]).map(
      (e) => e.path,
    );
    expect(bodyPaths).toEqual(expect.arrayContaining(['body.title', 'body.shares.0.bps']));
  });

  it('accepts a valid body', async () => {
    const response = await ctx.app.request('/api/test/echo?limit=5', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Launch', shares: [{ bps: 10_000 }] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ title: 'Launch', shares: [{ bps: 10_000 }] });
  });

  it('returns 400 for malformed JSON', async () => {
    const response = await ctx.app.request('/api/test/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"title": ',
    });
    expect(response.status).toBe(400);
    expect((await problemOf(response)).code).toBe('malformed_request');
  });

  it('returns a 404 problem for unknown routes, signed in under /api/v1', async () => {
    const outside = await ctx.app.request('/api/nope');
    expect(outside.status).toBe(404);
    expect((await problemOf(outside)).code).toBe('route_not_found');

    const signedOut = await ctx.app.request('/api/v1/nope');
    expect(signedOut.status).toBe(401);
    const signedIn = await ctx.app.request('/api/v1/nope', { headers: signedInAs('ada') });
    expect(signedIn.status).toBe(404);
    expect((await problemOf(signedIn)).code).toBe('route_not_found');
  });

  it('hides internals of unexpected errors and logs them', async () => {
    const response = await ctx.app.request('/api/test/throw/unknown-kind');
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toContain('internal_error');
    expect(text).not.toContain('secret internals');
    expect(text).not.toContain('at ');
    const logged = ctx.logger.find('unhandled error');
    expect(logged?.level).toBe('error');
  });

  it('sends CORS headers only to the configured origin', async () => {
    const allowed = await ctx.app.request('/api/v1/meta', { headers: { Origin: WEB_ORIGIN } });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

    const other = await ctx.app.request('/api/v1/meta', {
      headers: { Origin: 'https://evil.test' },
    });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();

    const preflight = await ctx.app.request('/api/v1/meta', {
      method: 'OPTIONS',
      headers: {
        Origin: WEB_ORIGIN,
        'Access-Control-Request-Method': 'PATCH',
        'Access-Control-Request-Headers': 'If-Match',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('PATCH');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('If-Match');
  });

  it('rejects bodies over the limit with 413', async () => {
    const response = await ctx.app.request('/api/test/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x'.repeat(2048), shares: [] }),
    });
    expect(response.status).toBe(413);
    expect((await problemOf(response)).code).toBe('payload_too_large');
  });

  it('rate limits per client address and recovers in the next window', async () => {
    const limited = setup({ rateLimit: { limit: 2, windowMs: 60_000 } });
    // The trusted proxy appends the address it was called from. What comes before it is the
    // client's to write, so a new forged address on every call changes nothing.
    let forged = 0;
    const call = (ip: string) =>
      limited.app.request('/api/v1/meta', {
        headers: { 'X-Forwarded-For': `192.0.2.${(forged += 1)}, ${ip}` },
      });

    expect((await call('203.0.113.5')).status).toBe(200);
    const second = await call('203.0.113.5');
    expect(second.headers.get('ratelimit-remaining')).toBe('0');
    const third = await call('203.0.113.5');
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toBe('60');
    expect((await problemOf(third)).code).toBe('rate_limited');

    expect((await call('198.51.100.7')).status).toBe(200);
    limited.clock.advance({ minutes: 1 });
    expect((await call('203.0.113.5')).status).toBe(200);
  });

  it('logs, at debug level, X-Forwarded-For and the address taken from it', async () => {
    const edge = setup({ trustedProxies: 2 });
    await edge.app.request('/api/v1/meta', {
      headers: { 'X-Forwarded-For': '192.0.2.1, 203.0.113.5, 10.0.0.1' },
    });
    expect(edge.logger.entries.filter((entry) => entry.message === 'client address')).toMatchObject(
      [
        {
          level: 'debug',
          fields: {
            forwardedFor: '192.0.2.1, 203.0.113.5, 10.0.0.1',
            clientAddress: '203.0.113.5',
          },
        },
      ],
    );
  });

  it('ignores X-Forwarded-For unless the proxy is trusted', async () => {
    const direct = setup({ trustedProxies: 0, rateLimit: { limit: 1, windowMs: 60_000 } });
    await direct.app.request('/api/v1/meta', { headers: { 'X-Forwarded-For': '1.1.1.1' } });
    const spoofed = await direct.app.request('/api/v1/meta', {
      headers: { 'X-Forwarded-For': '2.2.2.2' },
    });
    expect(spoofed.status).toBe(429);
  });

  it('serves the OpenAPI document and the docs page', async () => {
    const spec = await ctx.app.request('/api/openapi.json');
    expect(spec.status).toBe(200);
    const document = (await spec.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };
    expect(document.openapi).toBe('3.1.0');
    expect(document.paths['/api/v1/meta']).toBeDefined();
    expect(document.components.schemas.Problem).toBeDefined();

    const docs = await ctx.app.request('/api/docs');
    expect(docs.status).toBe(200);
    expect(docs.headers.get('content-type')).toContain('text/html');
    expect(await docs.text()).toContain('/api/openapi.json');
  });
});
