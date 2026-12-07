import pg from 'pg';
import type { Logger } from '../../ports/logger.js';

export interface PostgresListenerOptions {
  /** A direct connection: LISTEN needs a session of its own, which a transaction pooler won't keep. */
  readonly url: string;
  readonly channel: string;
  readonly logger: Logger;
  readonly onNotify: (payload: string) => void;
  /** Pause before reopening a dropped connection. Default 2 seconds. */
  readonly reconnectDelayMs?: number;
  readonly applicationName?: string;
}

/**
 * One dedicated connection that LISTENs on a channel and passes each notification on. A dropped
 * connection is reopened after a pause. Notifications sent while it is down are lost, so whoever
 * relies on them also polls.
 */
export class PostgresListener {
  readonly #options: PostgresListenerOptions;
  #client: pg.Client | undefined;
  #stopped = true;
  #reconnect: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PostgresListenerOptions) {
    this.#options = options;
  }

  /** Connects and starts listening. Rejects when the first connection fails. */
  async start(): Promise<void> {
    if (!this.#stopped) return;
    this.#stopped = false;
    try {
      await this.#connect();
    } catch (error) {
      this.#stopped = true;
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#reconnect);
    this.#reconnect = undefined;
    const client = this.#client;
    this.#client = undefined;
    await client?.end().catch(() => undefined);
  }

  async #connect(): Promise<void> {
    const { url, channel, applicationName } = this.#options;
    const client = new pg.Client({
      connectionString: url,
      application_name: applicationName ?? 'troupe-listener',
    });
    client.on('notification', (message) => {
      if (message.channel === channel) this.#options.onNotify(message.payload ?? '');
    });
    client.on('error', (error) => {
      this.#options.logger.warn({ channel, err: error.message }, 'database listener failed');
      this.#lost(client);
    });
    client.on('end', () => {
      this.#lost(client);
    });
    try {
      await client.connect();
      await client.query(`listen ${client.escapeIdentifier(channel)}`);
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    if (this.#stopped) {
      await client.end();
      return;
    }
    this.#client = client;
  }

  /** The connection in use dropped: forget it and reconnect after a pause. */
  #lost(client: pg.Client): void {
    if (this.#client !== client) return;
    this.#client = undefined;
    client.end().catch(() => undefined);
    this.#scheduleReconnect();
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#reconnect) return;
    const { channel, logger, reconnectDelayMs } = this.#options;
    this.#reconnect = setTimeout(() => {
      this.#reconnect = undefined;
      if (this.#stopped) return;
      this.#connect().then(
        () => {
          logger.info({ channel }, 'database listener reconnected');
        },
        (error: unknown) => {
          logger.warn(
            { channel, err: error instanceof Error ? error.message : String(error) },
            'database listener could not reconnect',
          );
          this.#scheduleReconnect();
        },
      );
    }, reconnectDelayMs ?? 2_000);
  }
}
