import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFound } from '../domain/errors.js';
import { NO_TELEMETRY } from '../ports/telemetry.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import {
  envelopeOf,
  framesOf,
  parseDsn,
  REPORTS_PER_MINUTE,
  SentryReporter,
  sentryEvent,
} from './sentry.js';

const APP_ROOT = '/Users/ada/repos/troupe/apps/api';

describe('parseDsn', () => {
  it("finds the envelope endpoint and the project's public key", () => {
    expect(parseDsn('https://public@o12.ingest.sentry.io/345')).toEqual({
      envelopeUrl: 'https://o12.ingest.sentry.io/api/345/envelope/',
      publicKey: 'public',
    });
    expect(parseDsn('http://public@127.0.0.1:9000/sentry/7').envelopeUrl).toBe(
      'http://127.0.0.1:9000/sentry/api/7/envelope/',
    );
  });

  it('refuses something that is not a DSN', () => {
    expect(() => parseDsn('https://o12.ingest.sentry.io/345')).toThrow('Not a Sentry DSN.');
    expect(() => parseDsn('https://public@o12.ingest.sentry.io/project')).toThrow();
  });
});

describe('sentryEvent', () => {
  const error = new Error(
    'Payout 0190f1c2-3a4b-7c5d-8e6f-0123456789ab failed for ada@example.com',
    {
      cause: new TypeError('fetch failed: connect ECONNREFUSED 10.0.0.12:443'),
    },
  );
  error.stack =
    `Error: ${error.message}\n` +
    `    at PayoutService.send (file://${APP_ROOT}/src/services/payouts.ts:120:11)\n` +
    `    at async run (${APP_ROOT}/node_modules/pg-boss/dist/manager.js:500:7)\n` +
    '    at node:internal/process/task_queues:95:5';

  const event = sentryEvent({
    error,
    context: { source: 'job', where: 'payout.send', id: '0190f1c2-0000-7000-8000-000000000001' },
    eventId: 'a'.repeat(32),
    at: new Date('2026-12-10T12:00:00.000Z'),
    environment: 'production',
    role: 'worker',
    traceId: 'b'.repeat(32),
    appRoot: APP_ROOT,
  });

  it("holds the error's type, its scrubbed message and stack, and where it happened", () => {
    expect(event).toMatchObject({
      event_id: 'a'.repeat(32),
      timestamp: 1_796_904_000,
      platform: 'node',
      level: 'error',
      environment: 'production',
      tags: {
        source: 'job',
        role: 'worker',
        where: 'payout.send',
        id: '0190f1c2-0000-7000-8000-000000000001',
        trace_id: 'b'.repeat(32),
      },
    });
    const [cause, top] = (event['exception'] as { values: Record<string, unknown>[] }).values;
    expect(cause).toMatchObject({
      type: 'TypeError',
      value: 'fetch failed: connect ECONNREFUSED [ip]:443',
    });
    expect(top).toMatchObject({
      type: 'Error',
      value: 'Payout [id] failed for [email]',
      mechanism: { type: 'generic', handled: true },
      stacktrace: {
        frames: [
          { filename: 'node:internal/process/task_queues', in_app: false },
          { filename: 'node_modules/pg-boss/dist/manager.js', function: 'run', in_app: false },
          {
            filename: 'src/services/payouts.ts',
            function: 'PayoutService.send',
            lineno: 120,
            colno: 11,
            in_app: true,
          },
        ],
      },
    });
  });

  it('sends nothing about the request, the person, the machine or the code around a line', () => {
    const json = JSON.stringify(event);
    for (const field of ['request', 'user', 'server_name', 'contexts', 'extra', 'breadcrumbs']) {
      expect(event).not.toHaveProperty(field);
    }
    expect(json).not.toContain('ada');
    expect(json).not.toContain('/Users/');
    expect(json).not.toContain('context_line');
  });

  it('reads a stack without frames, and errors that are not errors', () => {
    expect(framesOf(undefined, APP_ROOT)).toEqual([]);
    const thrown = sentryEvent({
      error: 'a string, thrown',
      context: { source: 'process', where: 'unhandledRejection' },
      eventId: 'c'.repeat(32),
      at: new Date(0),
      environment: 'test',
      role: 'api',
      traceId: null,
      appRoot: APP_ROOT,
    });
    expect(thrown['exception']).toEqual({
      values: [
        {
          type: 'Error',
          value: 'a string, thrown',
          mechanism: { type: 'generic', handled: false },
        },
      ],
    });
    expect(thrown['tags']).toEqual({ source: 'process', role: 'api', where: 'unhandledRejection' });

    const values = (error: unknown) =>
      (
        sentryEvent({
          error,
          context: { source: 'process' },
          eventId: 'c'.repeat(32),
          at: new Date(0),
          environment: 'test',
          role: 'api',
          traceId: null,
          appRoot: APP_ROOT,
        })['exception'] as { values: { value: string }[] }
      ).values.map(({ value }) => value);
    // An object's fields never leave, whatever they hold; a number says itself.
    expect(values({ email: 'ada@example.com', token: 'a'.repeat(22) })).toEqual([
      'Something that is not an Error was thrown: object.',
    ]);
    expect(values(null)).toEqual(['Something that is not an Error was thrown: null.']);
    expect(values(42)).toEqual(['42']);
  });

  it('keeps the 50 newest frames, oldest first', () => {
    const stack = [
      'Error: deep',
      ...Array.from(
        { length: 60 },
        (_, depth) => `    at f${depth} (${APP_ROOT}/src/x.ts:${depth + 1}:1)`,
      ),
    ].join('\n');
    const frames = framesOf(stack, APP_ROOT);
    expect(frames).toHaveLength(50);
    expect(frames.map(({ function: name }) => name)).toEqual(
      Array.from({ length: 50 }, (_, index) => `f${49 - index}`),
    );
  });

  it('reads a stack in time in proportion to its length, whatever its message holds', () => {
    // A message can put any lines in a stack, such as these, which a looser pattern reads slowly.
    const message = [
      `    at ${'a ('.repeat(50_000)}`,
      ...Array.from({ length: 2_000 }, () => `    at ${'a ('.repeat(330)}`),
    ].join('\n');
    const stack = `Error: ${message}\n    at handle (${APP_ROOT}/src/http/app.ts:12:3)`;
    const started = performance.now();
    const frames = framesOf(stack, APP_ROOT);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(frames).toEqual([
      { filename: 'src/http/app.ts', function: 'handle', lineno: 12, colno: 3, in_app: true },
    ]);
  });

  it('packs one event in an envelope: a header, the item header and the event', () => {
    const envelope = envelopeOf({ event_id: 'd'.repeat(32), message: 'é' }, new Date(0));
    const [header, item, body] = envelope.split('\n');
    expect(JSON.parse(header ?? '')).toEqual({
      event_id: 'd'.repeat(32),
      sent_at: '1970-01-01T00:00:00.000Z',
    });
    expect(JSON.parse(item ?? '')).toEqual({
      type: 'event',
      length: Buffer.byteLength(body ?? ''),
    });
    expect(JSON.parse(body ?? '')).toEqual({ event_id: 'd'.repeat(32), message: 'é' });
  });
});

describe('SentryReporter against a local server', () => {
  interface Received {
    readonly path: string;
    readonly headers: IncomingMessage['headers'];
    readonly body: string;
  }
  let server: Server;
  let received: Received[];
  let status: number;
  let retryAfter: string | null;
  let dsn: string;
  let clock: FixedClock;
  let logger: MemoryLogger;

  beforeEach(async () => {
    received = [];
    status = 200;
    retryAfter = null;
    server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8').on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        received.push({ path: request.url ?? '', headers: request.headers, body });
        if (retryAfter !== null) response.setHeader('Retry-After', retryAfter);
        response.writeHead(status).end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    dsn = `http://public@127.0.0.1:${port}/42`;
    clock = new FixedClock('2026-12-10T12:00:00.000Z');
    logger = new MemoryLogger();
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function reporter() {
    return new SentryReporter({
      dsn,
      environment: 'test',
      role: 'api',
      logger,
      clock,
      telemetry: NO_TELEMETRY,
      appRoot: APP_ROOT,
    });
  }

  it('posts an envelope with its key, and nothing for a domain error', async () => {
    const errors = reporter();
    errors.report(new NotFound('project_not_found', 'Project not found.'), { source: 'http' });
    errors.report(new Error('The ledger was locked.'), { source: 'http', where: 'POST /x' });
    await errors.flush(2_000);

    expect(received).toHaveLength(1);
    const [envelope] = received;
    expect(envelope?.path).toBe('/api/42/envelope/');
    expect(envelope?.headers['content-type']).toBe('application/x-sentry-envelope');
    expect(envelope?.headers['x-sentry-auth']).toContain('sentry_key=public');
    const event = JSON.parse(envelope?.body.split('\n')[2] ?? '') as Record<string, unknown>;
    expect(event).toMatchObject({ tags: { source: 'http', where: 'POST /x' } });
  });

  it(`sends at most ${REPORTS_PER_MINUTE} a minute, and says it held some back`, async () => {
    const errors = reporter();
    for (let n = 0; n < REPORTS_PER_MINUTE + 5; n += 1) {
      errors.report(new Error(`failure ${n}`), { source: 'job' });
    }
    await errors.flush(2_000);
    expect(received).toHaveLength(REPORTS_PER_MINUTE);
    expect(logger.find('error reports held back: too many, or Sentry asked to wait')).toBeDefined();

    clock.advance({ minutes: 1 });
    errors.report(new Error('later'), { source: 'job' });
    await errors.flush(2_000);
    expect(received).toHaveLength(REPORTS_PER_MINUTE + 1);
  });

  it('waits as long as Sentry asks when it answers 429', async () => {
    const errors = reporter();
    status = 429;
    retryAfter = '120';
    errors.report(new Error('first'), { source: 'job' });
    await errors.flush(2_000);
    expect(logger.find('error tracker asked to wait')).toMatchObject({
      fields: { waitMs: 120_000 },
    });

    status = 200;
    errors.report(new Error('too soon'), { source: 'job' });
    await errors.flush(2_000);
    expect(received).toHaveLength(1);

    clock.advance({ minutes: 2 });
    errors.report(new Error('after the wait'), { source: 'job' });
    await errors.flush(2_000);
    expect(received).toHaveLength(2);
  });

  it('logs a refusal or an unreachable Sentry, and never throws', async () => {
    const errors = reporter();
    status = 400;
    errors.report(new Error('refused'), { source: 'job' });
    await errors.flush(2_000);
    expect(logger.find('error report refused')).toMatchObject({ fields: { status: 400 } });

    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    errors.report(new Error('unreachable'), { source: 'job' });
    await expect(errors.flush(2_000)).resolves.toBeUndefined();
  });
});
