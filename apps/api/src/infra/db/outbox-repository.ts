import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, min, sql } from 'drizzle-orm';
import { type DomainEvent, type StreamPosition, streamsOf } from '../../domain/events.js';
import type {
  OutboxEvent,
  OutboxRepository,
  PendingEvents,
  ProcessedEventRepository,
  StreamEntry,
} from '../../repositories/outbox.js';
import {
  outboxEvents,
  outboxStreamEvents,
  outboxStreams,
  processedEvents,
} from './schema/outbox.js';
import type { Executor, PostgresUnitOfWork } from './unit-of-work.js';

/** The channel committed appends notify, with the new event ids (comma-separated) as payload. */
export const OUTBOX_CHANNEL = 'troupe_outbox';
/** Taken by every numbering pass, so relays on several workers number one at a time. */
const SEQUENCE_LOCK_KEY = 7_204_002;
/** Postgres caps a notification payload at 8000 bytes: 200 ids and commas stay under it. */
const IDS_PER_NOTIFICATION = 200;

type EventRow = typeof outboxEvents.$inferSelect;

/**
 * The outbox in Postgres. An append inserts the events and queues a NOTIFY in the unit's
 * transaction; Postgres delivers notifications only on commit, so a listener never hears about a
 * rolled-back event.
 *
 * Numbering takes a transaction-level advisory lock, then reads pending events in insert order.
 * A read committed snapshot taken after the lock sees every event committed so far, so an event
 * that commits later gets a later number: numbers follow commits, not inserts, and a reader that
 * saw number N never finds a new event below it.
 */
export class PostgresOutboxRepository implements OutboxRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async append(events: readonly DomainEvent[], traceParent: string | null = null): Promise<void> {
    const tx = this.#uow.transaction('OutboxRepository.append');
    if (events.length === 0) return;
    await tx.insert(outboxEvents).values(
      events.map((event) => ({
        id: event.id,
        type: event.type,
        projectId: event.projectId,
        actorId: event.actorId,
        via: event.via,
        audience: event.audience,
        payload: event.payload,
        occurredAt: event.occurredAt,
        traceParent,
      })),
    );
    for (let start = 0; start < events.length; start += IDS_PER_NOTIFICATION) {
      const ids = events.slice(start, start + IDS_PER_NOTIFICATION).map((event) => event.id);
      await tx.execute(sql`select pg_notify(${OUTBOX_CHANNEL}, ${ids.join(',')})`);
    }
  }

  async sequencePending(limit: number, at: Date): Promise<OutboxEvent[]> {
    const tx = this.#uow.transaction('OutboxRepository.sequencePending');
    await tx.execute(sql`select pg_advisory_xact_lock(${SEQUENCE_LOCK_KEY})`);
    const rows = await tx
      .select()
      .from(outboxEvents)
      .where(isNull(outboxEvents.relayedAt))
      .orderBy(asc(outboxEvents.position))
      .limit(limit);
    for (const row of rows) {
      if (row.sequencedAt !== null) continue;
      for (const stream of streamsOf(row)) {
        const [counter] = await tx
          .insert(outboxStreams)
          .values({ stream, lastSequence: 1 })
          .onConflictDoUpdate({
            target: outboxStreams.stream,
            set: { lastSequence: sql`${outboxStreams.lastSequence} + 1` },
          })
          .returning({ sequence: outboxStreams.lastSequence });
        if (!counter) throw new Error('The stream counter upsert returned no row.');
        await tx
          .insert(outboxStreamEvents)
          .values({ stream, sequence: counter.sequence, eventId: row.id });
      }
      await tx.update(outboxEvents).set({ sequencedAt: at }).where(eq(outboxEvents.id, row.id));
    }
    return this.#withPositions(tx, rows);
  }

  async markRelayed(ids: readonly string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.#uow
      .executor()
      .update(outboxEvents)
      .set({ relayedAt: at })
      .where(inArray(outboxEvents.id, [...ids]));
  }

  async get(id: string): Promise<OutboxEvent | null> {
    const executor = this.#uow.executor();
    const rows = await executor.select().from(outboxEvents).where(eq(outboxEvents.id, id));
    const [event] = await this.#withPositions(executor, rows);
    return event ?? null;
  }

  async readStream(stream: string, afterSequence: number, limit: number): Promise<StreamEntry[]> {
    const rows = await this.#uow
      .executor()
      .select({ sequence: outboxStreamEvents.sequence, event: outboxEvents })
      .from(outboxStreamEvents)
      .innerJoin(outboxEvents, eq(outboxEvents.id, outboxStreamEvents.eventId))
      .where(
        and(eq(outboxStreamEvents.stream, stream), gt(outboxStreamEvents.sequence, afterSequence)),
      )
      .orderBy(asc(outboxStreamEvents.sequence))
      .limit(limit);
    return rows.map((row) => ({ sequence: row.sequence, event: domainEvent(row.event) }));
  }

  async streamHead(stream: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ last: outboxStreams.lastSequence })
      .from(outboxStreams)
      .where(eq(outboxStreams.stream, stream));
    return row?.last ?? 0;
  }

  async pending(): Promise<PendingEvents> {
    const [row] = await this.#uow
      .executor()
      .select({ count: sql<number>`count(*)::int`, oldestAt: min(outboxEvents.occurredAt) })
      .from(outboxEvents)
      .where(isNull(outboxEvents.relayedAt));
    return { count: row?.count ?? 0, oldestAt: row?.oldestAt ?? null };
  }

  async purgeRelayed(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(outboxEvents)
      .where(and(isNotNull(outboxEvents.relayedAt), lt(outboxEvents.relayedAt, before)));
    return purged.rowCount ?? 0;
  }

  async #withPositions(executor: Executor, rows: readonly EventRow[]): Promise<OutboxEvent[]> {
    if (rows.length === 0) return [];
    const entries = await executor
      .select()
      .from(outboxStreamEvents)
      .where(
        inArray(
          outboxStreamEvents.eventId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(outboxStreamEvents.stream));
    const positions = new Map<string, StreamPosition[]>();
    for (const entry of entries) {
      const list = positions.get(entry.eventId) ?? [];
      list.push({ stream: entry.stream, sequence: entry.sequence });
      positions.set(entry.eventId, list);
    }
    return rows.map((row) => ({
      ...domainEvent(row),
      positions: positions.get(row.id) ?? [],
      relayedAt: row.relayedAt,
      traceParent: row.traceParent,
    }));
  }
}

export class PostgresProcessedEventRepository implements ProcessedEventRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async markProcessed(consumer: string, eventId: string, at: Date): Promise<boolean> {
    const inserted = await this.#uow
      .transaction('ProcessedEventRepository.markProcessed')
      .insert(processedEvents)
      .values({ consumer, eventId, processedAt: at })
      .onConflictDoNothing()
      .returning({ eventId: processedEvents.eventId });
    return inserted.length === 1;
  }

  async isProcessed(consumer: string, eventId: string): Promise<boolean> {
    const rows = await this.#uow
      .executor()
      .select({ eventId: processedEvents.eventId })
      .from(processedEvents)
      .where(and(eq(processedEvents.consumer, consumer), eq(processedEvents.eventId, eventId)));
    return rows.length === 1;
  }

  async purgeBefore(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(processedEvents)
      .where(lt(processedEvents.processedAt, before));
    return purged.rowCount ?? 0;
  }
}

function domainEvent(row: EventRow): DomainEvent {
  const { id, type, projectId, actorId, via, audience, payload, occurredAt } = row;
  return { id, type, projectId, actorId, via, audience, payload, occurredAt };
}
