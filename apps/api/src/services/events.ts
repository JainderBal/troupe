import {
  type Audience,
  createEvent,
  type DomainEvent,
  type EventActor,
  type EventPayload,
} from '../domain/events.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { Telemetry } from '../ports/telemetry.js';
import type {
  OutboxEvent,
  OutboxRepository,
  ProcessedEventRepository,
} from '../repositories/outbox.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';

/** An event as a service describes it; the recorder adds the id and the time. */
export interface NewEvent {
  readonly type: string;
  readonly projectId: string | null;
  /** Who caused it and how: the request's actor, or `systemActor(...)` in a job. */
  readonly actor: EventActor;
  readonly audience: Audience;
  readonly payload?: EventPayload;
}

/** How services record what happened. */
export class EventRecorder {
  readonly #deps: {
    readonly outbox: OutboxRepository;
    readonly ids: IdGenerator;
    readonly clock: Clock;
    /** Whose trace the events join (#59); none by default. */
    readonly telemetry?: Telemetry;
  };

  constructor(deps: {
    outbox: OutboxRepository;
    ids: IdGenerator;
    clock: Clock;
    telemetry?: Telemetry;
  }) {
    this.#deps = deps;
  }

  /**
   * Records events in the current unit of work. They are relayed only if the unit commits. Only
   * inside `uow.run`.
   */
  async record(...events: readonly NewEvent[]): Promise<DomainEvent[]> {
    const occurredAt = this.#deps.clock.now();
    const created = events.map((event) =>
      createEvent({
        id: this.#deps.ids.next(),
        type: event.type,
        projectId: event.projectId,
        actorId: event.actor.userId,
        via: event.actor.via,
        audience: event.audience,
        payload: event.payload ?? {},
        occurredAt,
      }),
    );
    // The jobs delivering these events continue the current trace (#59).
    await this.#deps.outbox.append(created, this.#deps.telemetry?.traceParent() ?? null);
    return created;
  }
}

export type ConsumeOutcome = 'processed' | 'duplicate' | 'missing';

export interface EventConsumptionDeps {
  readonly unitOfWork: UnitOfWork;
  readonly outbox: OutboxRepository;
  readonly processed: ProcessedEventRepository;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** Hands an event to a consumer exactly once, however often it is delivered. */
export class EventConsumption {
  readonly #deps: EventConsumptionDeps;

  constructor(deps: EventConsumptionDeps) {
    this.#deps = deps;
  }

  /**
   * Runs `handle` in one unit of work with a record that `consumer` processed the event. The
   * handler's writes and the record commit together, so a redelivery finds the record and does
   * nothing. If the handler throws, both roll back and the job is retried.
   */
  async consume(
    consumer: string,
    eventId: string,
    handle: (event: OutboxEvent) => Promise<void>,
  ): Promise<ConsumeOutcome> {
    const outcome = await this.#deps.unitOfWork.run(async (): Promise<ConsumeOutcome> => {
      const event = await this.#deps.outbox.get(eventId);
      // Purged after its retention period, or never committed: nothing to do.
      if (!event) return 'missing';
      const first = await this.#deps.processed.markProcessed(
        consumer,
        eventId,
        this.#deps.clock.now(),
      );
      if (!first) return 'duplicate';
      await handle(event);
      return 'processed';
    });
    if (outcome !== 'processed') {
      this.#deps.logger.info({ consumer, eventId, outcome }, 'event skipped');
    }
    return outcome;
  }
}
