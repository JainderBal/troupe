import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { afterEach, describe, expect, it } from 'vitest';
import { NotFound } from '../domain/errors.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { createRecordingTelemetry } from '../testing/telemetry.js';
import { createOtlpTelemetry, MAX_ATTRIBUTE_LENGTH, parseOtlpHeaders } from './telemetry.js';

const TRACE_PARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;

describe('OtelTelemetry', () => {
  it('nests spans under the active one, in one trace', async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    expect(telemetry.traceId()).toBeNull();
    expect(telemetry.traceParent()).toBeNull();

    let insideId: string | null = null;
    const result = await telemetry.span('GET', { kind: 'server' }, async (span) => {
      span.rename('GET /api/v1/projects/:projectId');
      span.setAttributes({ 'http.route': '/api/v1/projects/:projectId' });
      insideId = telemetry.traceId();
      return telemetry.span('pg SELECT', { kind: 'client' }, () => Promise.resolve(42));
    });

    expect(result).toBe(42);
    const [query, request] = spans();
    expect(request?.name).toBe('GET /api/v1/projects/:projectId');
    expect(request?.kind).toBe(SpanKind.SERVER);
    expect(request?.attributes).toEqual({ 'http.route': '/api/v1/projects/:projectId' });
    expect(query?.kind).toBe(SpanKind.CLIENT);
    expect(query?.spanContext().traceId).toBe(request?.spanContext().traceId);
    expect(query?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
    expect(insideId).toBe(request?.spanContext().traceId);
    expect(telemetry.traceId()).toBeNull();
  });

  it('continues a trace from a traceparent, across the outbox or a job', async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    const carried = await telemetry.span('POST /tasks', {}, () =>
      Promise.resolve(telemetry.traceParent()),
    );
    expect(carried).toMatch(TRACE_PARENT);

    await telemetry.span('job task.created', { kind: 'consumer', parent: carried }, () =>
      Promise.resolve(),
    );
    await telemetry.span('job unrelated', { parent: '00-nonsense' }, () => Promise.resolve());
    await telemetry.span('job no parent', { parent: null }, () => Promise.resolve());

    const [request, job, malformed, orphan] = spans();
    expect(job?.spanContext().traceId).toBe(request?.spanContext().traceId);
    expect(job?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
    expect(job?.kind).toBe(SpanKind.CONSUMER);
    for (const fresh of [malformed, orphan]) {
      expect(fresh?.spanContext().traceId).not.toBe(request?.spanContext().traceId);
      expect(fresh?.parentSpanContext).toBeUndefined();
    }
  });

  it('marks a failure: a refusal by its code, anything else as an error', async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    await expect(
      telemetry.span('refused', {}, () =>
        Promise.reject(new NotFound('project_not_found', 'Project not found.')),
      ),
    ).rejects.toBeInstanceOf(NotFound);
    await expect(
      telemetry.span('broken', {}, () => Promise.reject(new TypeError('x is undefined'))),
    ).rejects.toBeInstanceOf(TypeError);
    await telemetry.span('answered 503', {}, (span) => {
      span.fail('503');
      return Promise.resolve();
    });

    const [refused, broken, failed] = spans();
    expect(refused?.attributes['error.type']).toBe('project_not_found');
    expect(refused?.status.code).toBe(SpanStatusCode.UNSET);
    expect(broken?.attributes['error.type']).toBe('TypeError');
    expect(broken?.status.code).toBe(SpanStatusCode.ERROR);
    expect(failed?.attributes['error.type']).toBe('503');
    expect(failed?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it(`cuts attribute values longer than ${MAX_ATTRIBUTE_LENGTH} characters`, async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    await telemetry.span(
      'pg SELECT',
      { attributes: { 'db.query.text': 'x'.repeat(MAX_ATTRIBUTE_LENGTH + 500) } },
      () => Promise.resolve(),
    );
    expect(spans()[0]?.attributes['db.query.text']).toHaveLength(MAX_ATTRIBUTE_LENGTH);
  });

  it('counts, records and gauges each metric with its attributes', async () => {
    const { telemetry, metrics } = createRecordingTelemetry();
    telemetry.count('troupe.mcp.tool.calls', 1, { tool: 'list_tasks', outcome: 'ok' });
    telemetry.count('troupe.mcp.tool.calls', 1, { tool: 'list_tasks', outcome: 'ok' });
    telemetry.count('troupe.mcp.tool.calls', 1, { tool: 'list_tasks', outcome: 'failed' });
    telemetry.record('http.server.request.duration', 0.25, { 'http.route': '/healthz' });
    telemetry.gauge('troupe.outbox.pending', 3);
    telemetry.gauge('troupe.outbox.pending', 5);

    expect(await metrics()).toEqual(
      expect.arrayContaining([
        {
          name: 'troupe.mcp.tool.calls',
          attributes: { tool: 'list_tasks', outcome: 'ok' },
          value: 2,
        },
        {
          name: 'troupe.mcp.tool.calls',
          attributes: { tool: 'list_tasks', outcome: 'failed' },
          value: 1,
        },
        {
          name: 'http.server.request.duration',
          attributes: { 'http.route': '/healthz' },
          value: 1,
        },
        { name: 'troupe.outbox.pending', attributes: {}, value: 5 },
      ]),
    );
  });
});

describe('parseOtlpHeaders', () => {
  it('reads comma-separated pairs, decoding their values', () => {
    expect(parseOtlpHeaders('Authorization=Basic%20aaaa, x-team = troupe')).toEqual({
      Authorization: 'Basic aaaa',
      'x-team': 'troupe',
    });
    expect(parseOtlpHeaders('signature=a=b')).toEqual({ signature: 'a=b' });
  });

  it('keeps a value that is not percent-encoded, and skips empty pairs', () => {
    expect(parseOtlpHeaders('x-raw=100%')).toEqual({ 'x-raw': '100%' });
    expect(parseOtlpHeaders('=a,b=,,c=1')).toEqual({ c: '1' });
    expect(parseOtlpHeaders('')).toEqual({});
  });
});

describe('createOtlpTelemetry against a local collector', () => {
  interface Export {
    readonly path: string;
    readonly headers: IncomingHttpHeaders;
    readonly bytes: number;
  }
  let server: Server | undefined;

  afterEach(async () => {
    const running = server;
    server = undefined;
    if (running === undefined) return;
    running.closeAllConnections();
    await new Promise<void>((resolve) => running.close(() => resolve()));
  });

  it('sends spans and metrics with its headers once flushed, to paths under the endpoint', async () => {
    const received: Export[] = [];
    server = createServer((request, response) => {
      let bytes = 0;
      request.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      request.on('end', () => {
        received.push({ path: request.url ?? '', headers: request.headers, bytes });
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      });
    });
    const listening = server;
    await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
    const { port } = listening.address() as AddressInfo;

    const telemetry = createOtlpTelemetry({
      endpoint: `http://127.0.0.1:${port}/otlp/`,
      headers: { authorization: `Basic ${'a'.repeat(12)}` },
      serviceName: 'troupe-test',
      logger: new MemoryLogger(),
    });
    await telemetry.span('GET /healthz', { kind: 'server' }, () => Promise.resolve());
    telemetry.count('troupe.jobs.runs', 1, { queue: 'email.send', outcome: 'completed' });
    await telemetry.flush();
    await telemetry.shutdown();

    const paths = received.map((sent) => sent.path);
    expect(paths).toContain('/otlp/v1/traces');
    expect(paths).toContain('/otlp/v1/metrics');
    for (const sent of received) {
      expect(sent.headers.authorization).toBe(`Basic ${'a'.repeat(12)}`);
      expect(sent.bytes).toBeGreaterThan(0);
    }
  });
});
