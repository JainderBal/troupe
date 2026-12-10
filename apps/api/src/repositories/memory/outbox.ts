import { type DomainEvent, type StreamPosition, streamsOf } from '../../domain/events.js';
import type {
  OutboxEvent,
  OutboxRepository,
  PendingEvents,
  ProcessedEventRepository,
  StreamEntry,
} from '../outbox.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';

interface EventRow extends DomainEvent {
  readonly position: number;
  readonly sequencedAt: Date | null;
  readonly relayedAt: Date | null;
  readonly traceParent: string | null;
}

interface StreamEventRow {
  readonly stream: string;
  readonly sequence: number;
  readonly eventId: string;
}

interface ProcessedRow {
  readonly consumer: string;
  readonly eventId: string;
  readonly processedAt: Date;
}

/**
 * The memory outbox. Its rows live in the store, so a unit that rolls back takes its events with
 * it. Listeners hear about every append; since memory units run one at a time, a relay they
 * trigger runs after the appending unit has committed or rolled back.
 */
export class MemoryOutboxRepository implements OutboxRepository {
  readonly #store: MemoryStore;
  readonly #uow: UnitOfWork;
  readonly #listeners: (() => void)[] = [];

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#store = store;
    this.#uow = uow;
  }

  /** Calls `listener` after every append. */
  onAppend(listener: () => void): void {
    this.#listeners.push(listener);
  }

  append(events: readonly DomainEvent[], traceParent: string | null = null): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('OutboxRepository.append'));
    }
    const rows = this.#events();
    let position = Math.max(0, ...[...rows.values()].map((row) => row.position));
    for (const event of events) {
      position += 1;
      rows.set(
        event.id,
        structuredClone({ ...event, position, sequencedAt: null, relayedAt: null, traceParent }),
      );
    }
    for (const listener of this.#listeners) listener();
    return Promise.resolve();
  }

  sequencePending(limit: number, at: Date): Promise<OutboxEvent[]> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('OutboxRepository.sequencePending'));
    }
    const rows = this.#events();
    const pending = [...rows.values()]
      .filter((row) => row.relayedAt === null)
      .sort((a, b) => a.position - b.position)
      .slice(0, limit);
    const counters = this.#store.table<number>('outbox_streams');
    const entries = this.#streamEvents();
    for (const row of pending) {
      if (row.sequencedAt !== null) continue;
      for (const stream of streamsOf(row)) {
        const sequence = (counters.get(stream) ?? 0) + 1;
        counters.set(stream, sequence);
        entries.set(streamEventId(stream, sequence), { stream, sequence, eventId: row.id });
      }
      rows.set(row.id, { ...row, sequencedAt: at });
    }
    return Promise.resolve(pending.map((row) => this.#toEvent(this.#require(row.id))));
  }

  markRelayed(ids: readonly string[], at: Date): Promise<void> {
    const rows = this.#events();
    for (const id of ids) {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, relayedAt: at });
    }
    return Promise.resolve();
  }

  get(id: string): Promise<OutboxEvent | null> {
    const row = this.#events().get(id);
    return Promise.resolve(row ? this.#toEvent(row) : null);
  }

  readStream(stream: string, afterSequence: number, limit: number): Promise<StreamEntry[]> {
    const rows = this.#events();
    const entries = [...this.#streamEvents().values()]
      .filter((entry) => entry.stream === stream && entry.sequence > afterSequence)
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, limit)
      .flatMap((entry) => {
        const row = rows.get(entry.eventId);
        return row ? [{ sequence: entry.sequence, event: domainEvent(row) }] : [];
      });
    return Promise.resolve(structuredClone(entries));
  }

  streamHead(stream: string): Promise<number> {
    return Promise.resolve(this.#store.table<number>('outbox_streams').get(stream) ?? 0);
  }

  purgeRelayed(before: Date): Promise<number> {
    const rows = this.#events();
    const entries = this.#streamEvents();
    let purged = 0;
    for (const row of [...rows.values()]) {
      if (row.relayedAt === null || row.relayedAt.getTime() >= before.getTime()) continue;
      rows.delete(row.id);
      purged += 1;
      for (const [id, entry] of entries) if (entry.eventId === row.id) entries.delete(id);
    }
    return Promise.resolve(purged);
  }

  pending(): Promise<PendingEvents> {
    const waiting = [...this.#events().values()].filter((row) => row.relayedAt === null);
    const oldest = Math.min(...waiting.map((row) => row.occurredAt.getTime()));
    return Promise.resolve({
      count: waiting.length,
      oldestAt: waiting.length === 0 ? null : new Date(oldest),
    });
  }

  #events(): Map<string, EventRow> {
    return this.#store.table<EventRow>('outbox_events');
  }

  #streamEvents(): Map<string, StreamEventRow> {
    return this.#store.table<StreamEventRow>('outbox_stream_events');
  }

  #require(id: string): EventRow {
    const row = this.#events().get(id);
    if (!row) throw new Error(`Outbox event ${id} vanished.`);
    return row;
  }

  #toEvent(row: EventRow): OutboxEvent {
    const positions: StreamPosition[] = [...this.#streamEvents().values()]
      .filter((entry) => entry.eventId === row.id)
      .map(({ stream, sequence }) => ({ stream, sequence }));
    return structuredClone({
      ...domainEvent(row),
      positions,
      relayedAt: row.relayedAt,
      traceParent: row.traceParent,
    });
  }
}

export class MemoryProcessedEventRepository implements ProcessedEventRepository {
  readonly #store: MemoryStore;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#store = store;
    this.#uow = uow;
  }

  markProcessed(consumer: string, eventId: string, at: Date): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('ProcessedEventRepository.markProcessed'));
    }
    const rows = this.#rows();
    const id = JSON.stringify([consumer, eventId]);
    if (rows.has(id)) return Promise.resolve(false);
    rows.set(id, { consumer, eventId, processedAt: new Date(at) });
    return Promise.resolve(true);
  }

  isProcessed(consumer: string, eventId: string): Promise<boolean> {
    return Promise.resolve(this.#rows().has(JSON.stringify([consumer, eventId])));
  }

  purgeBefore(before: Date): Promise<number> {
    const rows = this.#rows();
    let purged = 0;
    for (const [id, row] of rows) {
      if (row.processedAt.getTime() < before.getTime()) {
        rows.delete(id);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  #rows(): Map<string, ProcessedRow> {
    return this.#store.table<ProcessedRow>('processed_events');
  }
}

function streamEventId(stream: string, sequence: number): string {
  return JSON.stringify([stream, sequence]);
}

function domainEvent(row: EventRow): DomainEvent {
  const { id, type, projectId, actorId, via, audience, payload, occurredAt } = row;
  return { id, type, projectId, actorId, via, audience, payload, occurredAt };
}
