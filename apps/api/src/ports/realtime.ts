/** Called with the streams of one hint. It must return quickly: it only wakes readers. */
export type RealtimeListener = (streams: readonly string[]) => void;

/**
 * Tells every API instance which event streams have new numbered events, so the realtime streams
 * open there (#23) read them at once. A hint only: the outbox stays the source of truth, and a
 * stream that misses a hint catches up at its next heartbeat. The relay publishes once it has
 * numbered events. The Postgres version reaches every instance through LISTEN/NOTIFY; the memory
 * version reaches this process alone, which is where memory data relays.
 */
export interface RealtimeHub {
  /** Tells every instance that these streams have new events. Rejects if it could not. */
  publish(streams: readonly string[]): Promise<void>;
  /**
   * Calls `listener` with the streams of each hint this instance hears, until the returned
   * function is called. A listener that throws is logged and the others still hear.
   */
  subscribe(listener: RealtimeListener): () => void;
}
