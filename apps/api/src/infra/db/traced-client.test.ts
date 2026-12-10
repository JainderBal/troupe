import { SpanStatusCode } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import { createRecordingTelemetry } from '../../testing/telemetry.js';
import { operationOf, tracedQuery } from './traced-client.js';

describe('operationOf', () => {
  it('names a query by its first keyword, past any comments', () => {
    expect(operationOf('select 1')).toBe('SELECT');
    expect(operationOf('  INSERT INTO tasks (id) VALUES ($1)')).toBe('INSERT');
    expect(
      operationOf('/* relay */ -- numbering\n  with next as (select 1) update x set y = 1'),
    ).toBe('WITH');
    expect(operationOf('')).toBe('QUERY');
    expect(operationOf('(select 1)')).toBe('QUERY');
  });
});

describe('tracedQuery', () => {
  const answer = { rows: [{ one: 1 }] };

  it("runs a query in its span, with the text's placeholders and never its values", async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    const calls: unknown[][] = [];
    const query = (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve(answer);
    };

    await telemetry.span('POST /tasks', {}, async () => {
      await expect(
        tracedQuery(telemetry, query, ['select * from tasks where id = $1', ['secret-id']]),
      ).resolves.toBe(answer);
      await tracedQuery(telemetry, query, [{ text: 'delete from tasks', values: [] }]);
    });

    expect(calls).toHaveLength(2);
    const [select, remove, request] = spans();
    expect(select?.name).toBe('pg SELECT');
    expect(select?.attributes).toEqual({
      'db.system.name': 'postgresql',
      'db.operation.name': 'SELECT',
      'db.query.text': 'select * from tasks where id = $1',
    });
    expect(JSON.stringify(select?.attributes)).not.toContain('secret-id');
    expect(remove?.name).toBe('pg DELETE');
    expect(select?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
  });

  it('starts no trace of its own, and leaves cursors and streams alone', async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    const query = () => Promise.resolve(answer);

    await tracedQuery(telemetry, query, ['select 1']);
    await telemetry.span('job', {}, async () => {
      await tracedQuery(telemetry, query, [{ submit: () => undefined, text: 'select 1' }]);
    });

    expect(spans().map((span) => span.name)).toEqual(['job']);
  });

  it('ends a callback query when its callback is called, and fails it on an error', async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    const results: unknown[] = [];
    const query = (...args: unknown[]) => {
      const callback = args.at(-1) as (error: unknown, result: unknown) => void;
      setImmediate(() => {
        callback(args[0] === 'select 1' ? null : new Error('relation does not exist'), answer);
      });
    };

    await telemetry.span('worker', {}, async () => {
      for (const text of ['select 1', 'select * from nowhere']) {
        await new Promise<void>((resolve) => {
          const returned = tracedQuery(telemetry, query, [
            text,
            (error: unknown, result: unknown) => {
              results.push(error ?? result);
              resolve();
            },
          ]);
          expect(returned).toBeUndefined();
        });
      }
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(results[0]).toBe(answer);
    expect(results[1]).toBeInstanceOf(Error);
    const [ok, failed] = spans();
    expect(ok?.status.code).toBe(SpanStatusCode.UNSET);
    expect(failed?.status.code).toBe(SpanStatusCode.ERROR);
  });
});
