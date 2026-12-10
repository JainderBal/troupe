import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { MCP_ORIGIN } from '../testing/mcp.js';
import { publicScene } from '../testing/public-scene.js';

/**
 * Fuzzing what needs no sign-in (#57), and what a member's Claude Code sends with its token:
 * whatever arrives, Troupe answers it with a 2xx, 3xx or 4xx, never a 5xx, and no answer says
 * how Troupe works inside. Every refusal of the API is a problem document.
 *
 * The generators lean towards requests shaped as the route expects, with real links, tokens and
 * ids, so most get past validation to the rules behind it; the rest are anything at all.
 */

/** Limits out of the way, so every request reaches the code behind them. */
const NO_LIMIT = { limit: 1_000_000, windowMs: 60_000 };

/** Requests per endpoint. */
const RUNS = 80;

type Scene = Awaited<ReturnType<typeof publicScene>>;
let scene: Scene;
/** The names of the tools Ada's Claude Code is offered. */
let toolNames: string[];

beforeAll(async () => {
  scene = await publicScene({
    settings: {
      rateLimit: NO_LIMIT,
      lookupRateLimit: NO_LIMIT,
      pageRateLimit: NO_LIMIT,
      pledgeRateLimit: NO_LIMIT,
      purchaseRateLimit: NO_LIMIT,
      exportRateLimit: NO_LIMIT,
      privacyRateLimit: NO_LIMIT,
      agentRateLimit: NO_LIMIT,
    },
  });
  const listed = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  toolNames = (listed.result as { tools: { name: string }[] }).tools.map(({ name }) => name);
  expect(toolNames.length).toBeGreaterThan(20);
});

/** A JSON-RPC call to the MCP endpoint with Ada's token, and its answer. */
async function mcp(message: unknown): Promise<Record<string, unknown>> {
  const response = await scene.app.request(`${MCP_ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${scene.agentSecret}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(message),
  });
  const text = await response.text();
  const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
  return JSON.parse(data) as Record<string, unknown>;
}

/** Mostly `right`, sometimes anything. */
function mostly<T>(
  right: fc.Arbitrary<T>,
  ...others: fc.Arbitrary<unknown>[]
): fc.Arbitrary<unknown> {
  return fc.oneof(
    { arbitrary: right, weight: 6 },
    ...[fc.jsonValue(), fc.constant(null), ...others].map((arbitrary) => ({
      arbitrary,
      weight: 1,
    })),
  );
}

/** Text a header can carry: printable ASCII. */
const headerText = fc.stringMatching(/^[\x20-\x7e]{0,80}$/);

/** Mostly one of the real values; otherwise anything that might stand in a path segment. */
function segment(...real: string[]): fc.Arbitrary<string> {
  const anything = [
    fc.string({ maxLength: 64 }),
    fc.string({ unit: 'grapheme', maxLength: 32 }),
    fc.base64String({ maxLength: 64 }),
    fc.uuid(),
  ].map((arbitrary) => ({ arbitrary, weight: 1 }));
  return fc
    .oneof(
      ...(real.length > 0 ? [{ arbitrary: fc.constantFrom(...real), weight: 4 }] : []),
      ...anything,
    )
    .map((value) => (value === '' ? '%20' : encodeURIComponent(value)));
}

/** Any query string, with the parameters a route reads among others. */
function query(...names: string[]): fc.Arbitrary<string> {
  return fc
    .array(
      fc.tuple(fc.oneof(fc.constantFrom(...names, 'limit', 'cursor'), fc.string()), fc.string()),
      { maxLength: 4 },
    )
    .map((pairs) => (pairs.length === 0 ? '' : `?${new URLSearchParams(pairs).toString()}`));
}

/** Mostly JSON shaped like the route's own; otherwise any JSON, or no JSON at all. */
function body(shaped: fc.Arbitrary<unknown>): fc.Arbitrary<string> {
  return fc.oneof(
    { arbitrary: shaped.map((value) => JSON.stringify(value)), weight: 6 },
    { arbitrary: fc.jsonValue().map((value) => JSON.stringify(value)), weight: 1 },
    { arbitrary: fc.string({ maxLength: 200 }), weight: 1 },
    {
      arbitrary: fc.constantFrom(
        '',
        '{',
        '[]',
        'null',
        '{"__proto__":{"admin":true}}',
        'x'.repeat(4_096),
      ),
      weight: 1,
    },
  );
}

const contentType = fc.oneof(
  { arbitrary: fc.constant('application/json'), weight: 8 },
  {
    arbitrary: fc.constantFrom(
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=fuzz',
      'application/json; charset=utf-16',
    ),
    weight: 1,
  },
  { arbitrary: headerText, weight: 1 },
);

/** Something that might be meant as a number of cents. */
const cents = fc.oneof(
  { arbitrary: fc.integer({ min: 100, max: 1_000_000 }), weight: 4 },
  { arbitrary: fc.integer(), weight: 1 },
  { arbitrary: fc.double(), weight: 1 },
  { arbitrary: fc.constantFrom(0, -1, Number.MAX_SAFE_INTEGER, 1e21), weight: 1 },
  { arbitrary: fc.string(), weight: 1 },
);

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body?: string;
  readonly headers?: Record<string, string>;
  /** Whether its refusals are the API's problem documents: MCP answers in JSON-RPC. */
  readonly problems?: boolean;
}

/** Nothing of how Troupe works inside: no stack, no source file, no package, no SQL. */
const INTERNALS = /\bat .+\.[jt]s:\d+|node_modules|\bstack\b|\bselect .+ from\b|\bdrizzle\b/i;

async function send(request: Sent): Promise<void> {
  const { method, path, body: sent, headers = {}, problems = true } = request;
  const response = await scene.app.request(path, {
    method,
    headers: { 'X-Forwarded-For': '203.0.113.9', ...headers },
    ...(sent === undefined ? {} : { body: sent }),
  });
  const where = `${method} ${path} → ${response.status}`;
  expect(response.status, where).toBeLessThan(500);
  if (response.headers.get('content-type')?.startsWith('text/event-stream') === true) {
    await response.body?.cancel();
    return;
  }
  const text = await response.text();
  expect(text, where).not.toMatch(INTERNALS);
  if (response.status < 400 || !problems) return;
  expect(response.headers.get('content-type'), where).toBe('application/problem+json');
  expect(JSON.parse(text), where).toMatchObject({
    status: response.status,
    code: expect.any(String) as string,
    detail: expect.any(String) as string,
    requestId: expect.any(String) as string,
  });
}

/** Sends a request for every value generated, and checks each answer. */
async function fuzz<T>(values: fc.Arbitrary<T>, request: (value: T) => Sent): Promise<void> {
  await fc.assert(
    fc.asyncProperty(values, (value) => send(request(value))),
    { numRuns: RUNS },
  );
}

describe('public endpoints, fuzzed', () => {
  it('answer anything sent to the metadata', async () => {
    await fuzz(query('ref'), (sent) => ({ method: 'GET', path: `/api/v1/meta${sent}` }));
  });

  it('answer anything sent to a project page, by any link', async () => {
    await fuzz(
      fc.tuple(segment(scene.pageToken, scene.saleToken), query('ref'), headerText),
      ([token, sent, agent]) => ({
        method: 'GET',
        path: `/api/v1/public/pages/${token}${sent}`,
        headers: { 'User-Agent': agent },
      }),
    );
  });

  it('answer any pledge to a page, the live campaign’s included', async () => {
    const pledge = fc.record(
      {
        email: mostly(fc.emailAddress(), fc.string()),
        amountCents: cents,
        rewardId: mostly(fc.constant(scene.rewardId), fc.uuid(), fc.string()),
        ref: mostly(fc.constant(scene.ref), fc.string()),
      },
      { requiredKeys: ['email', 'amountCents'] },
    );
    await fuzz(
      fc.tuple(segment(scene.pageToken, scene.saleToken), body(pledge), contentType),
      ([token, sent, type]) => ({
        method: 'POST',
        path: `/api/v1/public/pages/${token}/pledges`,
        body: sent,
        headers: { 'Content-Type': type },
      }),
    );
  });

  it('answer anything sent with a pledge link: preview, pay and cancel', async () => {
    const tokens = fc.record({
      token: mostly(fc.constant(scene.pledgeToken), fc.string({ maxLength: 200 })),
    });
    await fuzz(
      fc.tuple(fc.constantFrom('preview', 'pay', 'cancel'), body(tokens), contentType),
      ([action, sent, type]) => ({
        method: 'POST',
        path: `/api/v1/public/pledges/${action}`,
        body: sent,
        headers: { 'Content-Type': type },
      }),
    );
  });

  it('answer any purchase through a page', async () => {
    const purchase = fc.record(
      {
        offerId: mostly(fc.constant(scene.offerId), fc.uuid(), fc.string()),
        ref: mostly(fc.constant(scene.ref), fc.string()),
      },
      { requiredKeys: ['offerId'] },
    );
    await fuzz(
      fc.tuple(segment(scene.saleToken, scene.pageToken), body(purchase), contentType),
      ([token, sent, type]) => ({
        method: 'POST',
        path: `/api/v1/public/pages/${token}/checkout`,
        body: sent,
        headers: { 'Content-Type': type },
      }),
    );
  });

  it('answer any invitation link', async () => {
    const tokens = fc.record({
      token: mostly(fc.constant(scene.inviteToken), fc.string({ maxLength: 200 })),
    });
    await fuzz(fc.tuple(body(tokens), contentType), ([sent, type]) => ({
      method: 'POST',
      path: '/api/v1/public/invitations/preview',
      body: sent,
      headers: { 'Content-Type': type },
    }));
  });

  it("answer anything sent to Clerk's and Stripe's webhooks, unsigned or signed wrong", async () => {
    await fuzz(
      fc.tuple(
        fc.constantFrom(
          '/api/webhooks/clerk',
          '/api/webhooks/stripe',
          '/api/webhooks/stripe/connect',
        ),
        body(fc.record({ id: fc.string(), type: fc.string(), data: fc.jsonValue() })),
        fc.record(
          {
            'svix-id': headerText,
            'svix-timestamp': fc.oneof(headerText, fc.integer().map(String)),
            'svix-signature': fc.oneof(
              headerText,
              fc.base64String().map((mac) => `v1,${mac}`),
            ),
            'Stripe-Signature': fc.oneof(
              headerText,
              fc
                .tuple(fc.integer(), fc.stringMatching(/^[0-9a-f]{0,64}$/))
                .map(([time, mac]) => `t=${time},v1=${mac}`),
            ),
            'Content-Type': contentType,
          },
          { requiredKeys: [] },
        ),
      ),
      ([path, sent, headers]) => ({ method: 'POST', path, body: sent, headers }),
    );
  });

  it("answer anything sent to the local storage driver's file links", async () => {
    await fuzz(
      fc.tuple(fc.constantFrom('PUT', 'GET'), segment(), fc.string({ maxLength: 300 })),
      ([method, token, sent]) =>
        method === 'PUT'
          ? {
              method,
              path: `/api/v1/uploads/${token}`,
              body: sent,
              headers: { 'Content-Type': 'image/png' },
            }
          : { method, path: `/api/v1/downloads/${token}` },
    );
  });

  it('answer any realtime stream ticket', async () => {
    await fuzz(
      fc.tuple(
        fc.oneof(
          fc.constant('me'),
          segment().map((id) => `projects/${id}`),
        ),
        query('ticket'),
      ),
      ([stream, sent]) => ({ method: 'GET', path: `/api/v1/realtime/${stream}/stream${sent}` }),
    );
  });

  it('answer anything sent to the MCP endpoint without a working token', async () => {
    await fuzz(
      fc.tuple(
        fc.constantFrom('POST', 'GET', 'DELETE'),
        fc.oneof(
          headerText,
          headerText.map((secret) => `Bearer ${secret}`),
          fc
            .tuple(fc.stringMatching(/^[a-z2-7]{8}$/), fc.stringMatching(/^[a-z2-7]{32}$/))
            .map(([prefix, secret]) => `Bearer trp_${prefix}_${secret}`),
        ),
        body(fc.jsonValue()),
      ),
      ([method, authorization, sent]) => ({
        method,
        path: `${MCP_ORIGIN}/mcp`,
        ...(method === 'POST' ? { body: sent } : {}),
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
      }),
    );
  });

  it("answer any call a member's Claude Code makes, with any tool and arguments", async () => {
    const ids = fc.oneof(
      { arbitrary: fc.constantFrom(scene.backedId, scene.offerId, scene.rewardId), weight: 3 },
      { arbitrary: fc.uuid(), weight: 1 },
      { arbitrary: fc.string(), weight: 1 },
    );
    const argument = fc.oneof(
      ids,
      cents,
      fc.string({ maxLength: 120 }),
      fc.boolean(),
      fc.jsonValue(),
    );
    const call = fc.record({
      jsonrpc: fc.constant('2.0'),
      id: fc.oneof(fc.integer(), fc.string()),
      method: mostly(
        fc.constantFrom(
          'tools/call',
          'tools/call',
          'tools/call',
          'tools/list',
          'initialize',
          'ping',
        ),
        fc.string(),
      ),
      params: mostly(
        fc.record({
          name: mostly(fc.constantFrom(...toolNames), fc.string()),
          arguments: mostly(
            fc.dictionary(
              fc.constantFrom(
                'projectId',
                'taskId',
                'costId',
                'applicationId',
                'submissionId',
                'channelId',
                'handle',
                'cursor',
                'limit',
                'status',
                'title',
                'body',
                'text',
                'note',
              ),
              argument,
              { maxKeys: 4 },
            ),
          ),
        }),
      ),
    });
    await fuzz(body(call), (sent) => ({
      method: 'POST',
      path: `${MCP_ORIGIN}/mcp`,
      body: sent,
      problems: false,
      headers: {
        Authorization: `Bearer ${scene.agentSecret}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
    }));
  });
});
