import type { Logger } from '../ports/logger.js';
import type { RealtimeListener } from '../ports/realtime.js';

/** A hub's subscribers. One that throws is logged, and the rest still hear the hint. */
export class RealtimeListeners {
  readonly #listeners = new Set<RealtimeListener>();
  readonly #logger: Logger;

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  add(listener: RealtimeListener): () => void {
    // Each subscription is its own entry, so the same function subscribed twice hears twice.
    const entry: RealtimeListener = (streams) => {
      listener(streams);
    };
    this.#listeners.add(entry);
    return () => {
      this.#listeners.delete(entry);
    };
  }

  notify(streams: readonly string[]): void {
    if (streams.length === 0) return;
    for (const listener of [...this.#listeners]) {
      try {
        listener(streams);
      } catch (error) {
        this.#logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          'realtime listener failed',
        );
      }
    }
  }
}
