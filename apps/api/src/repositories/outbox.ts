import type { DomainEvent, NumberedEvent } from '../domain/events.js';

/** An event as the outbox holds it. */
export interface OutboxEvent extends NumberedEvent {
  readonly relayedAt: Date | null;
  /**
   * The W3C `traceparent` of the work that recorded it, when traces are on (#59): the jobs that
   * deliver it continue that trace.
   */
  readonly traceParent: string | null;
}

/** Events committed and not yet handed to their consumers (#59). */
export interface PendingEvents {
  readonly count: number;
  /** When the oldest of them happened; null when there are none. */
  readonly oldestAt: Date | null;
}

/** One event of a stream, with its number there. */
export interface StreamEntry {
  readonly sequence: number;
  readonly event: DomainEvent;
}

/**
 * The transactional outbox. Services append events in the same unit of work as the change they
 * describe, so an event exists exactly when its change committed. The relay then numbers each
 * event in its streams (gap-free, one relay at a time) and hands it to consumers.
 */
export interface OutboxRepository {
  /**
   * Records events with the unit's other writes. They reach the relay only if the unit commits.
   * `traceParent` is the trace they were recorded in, if any. Only inside `uow.run`.
   */
  append(events: readonly DomainEvent[], traceParent?: string | null): Promise<void>;
  /**
   * Numbers the oldest committed events that are not relayed yet, in the order they were
   * appended: each gets the next number of each of its streams. Returns them, including events a
   * previous pass numbered but never marked relayed. Only inside `uow.run`; concurrent callers
   * take turns, so numbers are never shared or skipped.
   */
  sequencePending(limit: number, at: Date): Promise<OutboxEvent[]>;
  markRelayed(ids: readonly string[], at: Date): Promise<void>;
  get(id: string): Promise<OutboxEvent | null>;
  /** A stream's events numbered after `afterSequence`, in order. */
  readStream(stream: string, afterSequence: number, limit: number): Promise<StreamEntry[]>;
  /** The last number given out in the stream: 0 while it has none. */
  streamHead(stream: string): Promise<number>;
  /**
   * Deletes events relayed before `before` and returns how many. Stream counters stay, so numbers
   * never repeat.
   */
  purgeRelayed(before: Date): Promise<number>;
  /** How many events wait for the relay, and since when (#59). */
  pending(): Promise<PendingEvents>;
}

/** What each consumer has processed, so a redelivered event changes nothing. */
export interface ProcessedEventRepository {
  /**
   * Records that `consumer` processed the event, in the current unit. Returns false, and records
   * nothing, when it already had: the caller then skips the event. Only inside `uow.run`.
   */
  markProcessed(consumer: string, eventId: string, at: Date): Promise<boolean>;
  /** Whether `consumer` has processed the event, for a replay (#59). */
  isProcessed(consumer: string, eventId: string): Promise<boolean>;
  /** Deletes records made before `before` and returns how many. */
  purgeBefore(before: Date): Promise<number>;
}
