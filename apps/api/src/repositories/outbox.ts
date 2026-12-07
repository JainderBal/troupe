import type { DomainEvent } from '../domain/events.js';

/** An event's number in one of its streams. */
export interface StreamPosition {
  readonly stream: string;
  readonly sequence: number;
}

/** An event as the outbox holds it. */
export interface OutboxEvent extends DomainEvent {
  /** Its number in each of its streams. Empty until the relay numbers it. */
  readonly positions: readonly StreamPosition[];
  readonly relayedAt: Date | null;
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
   * Only inside `uow.run`.
   */
  append(events: readonly DomainEvent[]): Promise<void>;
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
  /**
   * Deletes events relayed before `before` and returns how many. Stream counters stay, so numbers
   * never repeat.
   */
  purgeRelayed(before: Date): Promise<number>;
}

/** What each consumer has processed, so a redelivered event changes nothing. */
export interface ProcessedEventRepository {
  /**
   * Records that `consumer` processed the event, in the current unit. Returns false, and records
   * nothing, when it already had: the caller then skips the event. Only inside `uow.run`.
   */
  markProcessed(consumer: string, eventId: string, at: Date): Promise<boolean>;
  /** Deletes records made before `before` and returns how many. */
  purgeBefore(before: Date): Promise<number>;
}
