import pg from 'pg';
import type { Telemetry } from '../../ports/telemetry.js';

type Query = (...args: unknown[]) => unknown;
type Callback = (error: unknown, result: unknown) => void;

/** The SQL keyword a query starts with, such as `SELECT`, for its span's name. */
export function operationOf(text: string): string {
  const keyword = /^\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*([A-Za-z]+)/.exec(text)?.[1];
  return keyword?.toUpperCase() ?? 'QUERY';
}

/** A query's text, when it is one: a string, or a config with `text`, not a cursor or a stream. */
function textOf(first: unknown): string | null {
  if (typeof first === 'string') return first;
  if (typeof first !== 'object' || first === null || 'submit' in first) return null;
  return 'text' in first && typeof first.text === 'string' ? first.text : null;
}

/**
 * A `pg` client class whose queries are spans (#59), for the pool behind Troupe's queries. A query
 * is traced only inside a span already, a request's or a job's, so the relay's polling and the
 * pool's own checks start no traces. The span carries the query's operation and its text, whose
 * values are placeholders (`$1`): never a value itself.
 */
export function tracedClient(
  telemetry: Telemetry,
): new (config?: string | pg.ClientConfig) => pg.Client {
  return class TracedClient extends pg.Client {
    constructor(config?: string | pg.ClientConfig) {
      super(config);
      const query = super.query.bind(this) as Query;
      Object.defineProperty(this, 'query', {
        value: (...args: unknown[]) => tracedQuery(telemetry, query, args),
        writable: true,
        configurable: true,
      });
    }
  };
}

/** Runs one call of a client's `query` in a span, promise form or callback form alike. */
export function tracedQuery(telemetry: Telemetry, query: Query, args: readonly unknown[]): unknown {
  const text = textOf(args[0]);
  if (text === null || telemetry.traceId() === null) return query(...args);
  const operation = operationOf(text);
  const options = {
    kind: 'client' as const,
    attributes: {
      'db.system.name': 'postgresql',
      'db.operation.name': operation,
      'db.query.text': text,
    },
  };
  const last = args.at(-1);
  if (typeof last !== 'function') {
    return telemetry.span(`pg ${operation}`, options, () => query(...args) as Promise<unknown>);
  }
  // The pool queries with a callback: the span ends when it is called.
  const callback = last as Callback;
  void telemetry
    .span(
      `pg ${operation}`,
      options,
      () =>
        new Promise<void>((resolve, reject) => {
          query(...args.slice(0, -1), (error: unknown, result: unknown) => {
            if (error) reject(error instanceof Error ? error : new Error('The query failed.'));
            else resolve();
            callback(error, result);
          });
        }),
    )
    .catch(() => undefined);
  return undefined;
}
