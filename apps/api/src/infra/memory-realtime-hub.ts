import type { Logger } from '../ports/logger.js';
import type { RealtimeHub, RealtimeListener } from '../ports/realtime.js';
import { RealtimeListeners } from './realtime-listeners.js';

/**
 * Hints within this process: with memory data the relay runs in the API process, next to every
 * stream it serves. Listeners hear a hint before `publish` resolves.
 */
export class MemoryRealtimeHub implements RealtimeHub {
  readonly #listeners: RealtimeListeners;

  constructor(logger: Logger) {
    this.#listeners = new RealtimeListeners(logger);
  }

  publish(streams: readonly string[]): Promise<void> {
    this.#listeners.notify([...new Set(streams)]);
    return Promise.resolve();
  }

  subscribe(listener: RealtimeListener): () => void {
    return this.#listeners.add(listener);
  }
}
