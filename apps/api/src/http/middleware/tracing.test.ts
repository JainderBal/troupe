import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import { NotFound } from '../../domain/errors.js';
import { RecordingErrorReporter } from '../../testing/error-reporter.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { createRecordingTelemetry } from '../../testing/telemetry.js';

const PROJECT = '0190f1c2-3a4b-7c5d-8e6f-0123456789ab';

function setup() {
  const recording = createRecordingTelemetry();
  const errors = new RecordingErrorReporter();
  const ctx = createTestApp({ telemetry: recording.telemetry, errors });
  ctx.app.get('/api/test/projects/:projectId', (c) => c.json({ id: c.req.param('projectId') }));
  ctx.app.get('/api/test/missing/:projectId', () => {
    throw new NotFound('project_not_found', 'Project not found.');
  });
  ctx.app.get('/api/test/broken/:projectId', () => {
    throw new Error('The ledger was locked.');
  });
  return { ...recording, ...ctx, errors };
}

describe('tracing', () => {
  it("names each request's span for its route, never its path, and times it", async () => {
    const t = setup();
    const response = await t.app.request(`/api/test/projects/${PROJECT}`);
    expect(response.status).toBe(200);

    const [span] = t.spans();
    expect(span?.name).toBe('GET /api/test/projects/:projectId');
    expect(span?.kind).toBe(SpanKind.SERVER);
    expect(span?.attributes).toEqual({
      'http.request.method': 'GET',
      'http.route': '/api/test/projects/:projectId',
      'http.response.status_code': 200,
    });
    expect(JSON.stringify(span?.attributes)).not.toContain(PROJECT);
    expect(await t.metrics()).toContainEqual({
      name: 'http.server.request.duration',
      attributes: {
        'http.request.method': 'GET',
        'http.route': '/api/test/projects/:projectId',
        'http.response.status_code': 200,
      },
      value: 1,
    });
  });

  it('starts a trace of its own, whatever trace the caller claims, and logs it', async () => {
    const t = setup();
    await t.app.request(`/api/test/projects/${PROJECT}`, {
      headers: { traceparent: `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01` },
    });

    const [span] = t.spans();
    const traceId = span?.spanContext().traceId;
    expect(traceId).not.toBe('a'.repeat(32));
    expect(span?.parentSpanContext).toBeUndefined();
    expect(t.logger.find('request')?.fields).toMatchObject({ traceId });
  });

  it('keeps paths out of the span of a request no route matched', async () => {
    const t = setup();
    const response = await t.app.request(`/api/v1/nope/${PROJECT}`, { headers: signedInAs('ada') });
    expect(response.status).toBe(404);

    const [span] = t.spans();
    expect(span?.name).not.toContain(PROJECT);
    expect(span?.attributes['http.route']).not.toContain(PROJECT);
  });

  it('fails the span of a 5xx and reports the error, but not a refusal', async () => {
    const t = setup();
    expect((await t.app.request(`/api/test/missing/${PROJECT}`)).status).toBe(404);
    const broken = await t.app.request(`/api/test/broken/${PROJECT}`);
    expect(broken.status).toBe(500);

    const [missing, failed] = t.spans();
    expect(missing?.status.code).toBe(SpanStatusCode.UNSET);
    expect(failed?.status.code).toBe(SpanStatusCode.ERROR);
    expect(failed?.attributes['error.type']).toBe('500');
    expect(t.errors.reports).toEqual([
      {
        error: new Error('The ledger was locked.'),
        context: {
          source: 'http',
          where: 'GET /api/test/broken/:projectId',
          id: broken.headers.get('x-request-id'),
        },
      },
    ]);
  });
});
