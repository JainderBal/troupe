import { randomUUID } from 'node:crypto';
import { SpanKind } from '@opentelemetry/api';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { createContainer } from '../src/container.js';
import { testConfig } from '../src/testing/config.js';
import { signedInAs } from '../src/testing/identity.js';
import { MemoryLogger } from '../src/testing/memory-logger.js';
import { useTestDatabase } from '../src/testing/postgres.js';
import { createRecordingTelemetry } from '../src/testing/telemetry.js';

const testDatabase = useTestDatabase();

const traceOf = (span: ReadableSpan) => span.spanContext().traceId;

describe('one trace from a request to its jobs (#59)', () => {
  it('follows a request through its queries and the outbox to the jobs in the worker', async () => {
    const recording = createRecordingTelemetry();
    const config = testConfig({ DATABASE_URL: testDatabase.url });
    const api = createContainer(config, {
      logger: new MemoryLogger(),
      telemetry: recording.telemetry,
    });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      telemetry: recording.telemetry,
      jobPollingIntervalSeconds: 0.5,
    });
    try {
      await Promise.all([api.start(), worker.start()]);
      const created = await api.app.request('/api/v1/projects', {
        method: 'POST',
        headers: { ...signedInAs(`dev-${randomUUID()}`), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Traced' }),
      });
      expect(created.status).toBe(201);

      const request = recording.spans().find((span) => span.name === 'POST /api/v1/projects');
      if (request === undefined) throw new Error('expected a span for the request');
      const inTrace = () => recording.spans().filter((span) => traceOf(span) === traceOf(request));
      const activity = () => inTrace().find((span) => span.name === 'job events.activity');
      // The worker relays the event, then its consumers' jobs run in the request's trace.
      await expect.poll(activity, { timeout: 15_000 }).toBeDefined();
      const job = activity();

      // The request's own queries: in it, named for what they did.
      const queries = inTrace().filter(
        (span) =>
          span.name.startsWith('pg ') &&
          span.parentSpanContext?.spanId === request.spanContext().spanId,
      );
      expect(queries.map((span) => span.name)).toEqual(
        expect.arrayContaining(['pg BEGIN', 'pg INSERT', 'pg SELECT', 'pg COMMIT']),
      );
      expect(queries.every((span) => span.kind === SpanKind.CLIENT)).toBe(true);
      // The job: a consumer of the request, through the outbox and the job's payload.
      expect(job?.kind).toBe(SpanKind.CONSUMER);
      expect(job?.parentSpanContext?.spanId).toBe(request.spanContext().spanId);
      expect(job?.attributes['troupe.job.queue']).toBe('events.activity');
      // And the job's own queries, in the same trace.
      expect(
        inTrace().some(
          (span) =>
            span.name.startsWith('pg ') &&
            span.parentSpanContext?.spanId === job?.spanContext().spanId,
        ),
      ).toBe(true);
      // Nothing the worker did on its own, such as polling the outbox, started a trace.
      const roots = recording.spans().filter((span) => span.parentSpanContext === undefined);
      expect(roots.map((span) => span.name)).toEqual(['POST /api/v1/projects']);
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });
});
