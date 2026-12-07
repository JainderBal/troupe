import { sql } from 'drizzle-orm';
import type { Logger } from '../../ports/logger.js';
import type { RealtimeHub, RealtimeListener } from '../../ports/realtime.js';
import { RealtimeListeners } from '../realtime-listeners.js';
import type { Database } from './database.js';
import { PostgresListener } from './listener.js';

/** The channel realtime hints go out on, with stream names (comma-separated) as payload. */
export const REALTIME_CHANNEL = 'troupe_realtime';
/** Postgres caps a notification payload at 8000 bytes: a hint stays under it. */
const PAYLOAD_BYTES = 7_900;

export interface PostgresRealtimeHubOptions {
  /** The pool hints are sent through. */
  readonly db: Database;
  /** A direct connection to listen on (see `PostgresListener`). */
  readonly listenUrl: string;
  readonly logger: Logger;
  readonly reconnectDelayMs?: number;
  readonly applicationName?: string;
}

/**
 * Hints through Postgres: `publish` sends a NOTIFY at once, outside any transaction, and every
 * instance that has started its hub hears it on a dedicated connection, the publisher included. An
 * instance only listens once `start` is called: the worker, which only publishes, never does.
 * Hints sent while a listener is reconnecting are lost; the streams catch up at their heartbeat.
 */
export class PostgresRealtimeHub implements RealtimeHub {
  readonly #db: Database;
  readonly #listeners: RealtimeListeners;
  readonly #listener: PostgresListener;

  constructor(options: PostgresRealtimeHubOptions) {
    this.#db = options.db;
    this.#listeners = new RealtimeListeners(options.logger);
    this.#listener = new PostgresListener({
      url: options.listenUrl,
      channel: REALTIME_CHANNEL,
      logger: options.logger,
      reconnectDelayMs: options.reconnectDelayMs,
      applicationName: options.applicationName ?? 'troupe-realtime',
      onNotify: (payload) => {
        this.#listeners.notify(payload === '' ? [] : payload.split(','));
      },
    });
  }

  async publish(streams: readonly string[]): Promise<void> {
    for (const payload of hintPayloads(streams)) {
      await this.#db.execute(sql`select pg_notify(${REALTIME_CHANNEL}, ${payload})`);
    }
  }

  subscribe(listener: RealtimeListener): () => void {
    return this.#listeners.add(listener);
  }

  /** Starts hearing hints. Rejects when the first connection fails. */
  start(): Promise<void> {
    return this.#listener.start();
  }

  stop(): Promise<void> {
    return this.#listener.stop();
  }
}

/**
 * The payloads that carry these streams, each once, every payload within Postgres's limit. Stream
 * names (`project:<id>`, `user:<id>`) hold no commas.
 */
export function hintPayloads(streams: readonly string[]): string[] {
  const payloads: string[] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const stream of new Set(streams)) {
    const size = Buffer.byteLength(stream) + 1;
    if (current.length > 0 && bytes + size > PAYLOAD_BYTES) {
      payloads.push(current.join(','));
      current = [];
      bytes = 0;
    }
    current.push(stream);
    bytes += size;
  }
  if (current.length > 0) payloads.push(current.join(','));
  return payloads;
}
