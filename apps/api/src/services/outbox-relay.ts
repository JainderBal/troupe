import { InvalidState, NotFound } from '../domain/errors.js';
import type { Clock } from '../ports/clock.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { RealtimeHub } from '../ports/realtime.js';
import type {
  OutboxEvent,
  OutboxRepository,
  ProcessedEventRepository,
} from '../repositories/outbox.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';

/** One consumer's interest: the job queue that delivers to it and the event types it wants. */
export interface EventSubscription {
  /** The consumer's name, as it records the events it processed. */
  readonly consumer: string;
  readonly queue: string;
  readonly types: readonly string[] | '*';
}

/** What replaying an event did (#59). */
export interface EventReplay {
  readonly eventId: string;
  readonly type: string;
  /** The consumers it was sent to again. */
  readonly sent: readonly string[];
  /** The consumers that had processed it already, which it was not sent to. */
  readonly processed: readonly string[];
}

export interface OutboxRelayDeps {
  readonly unitOfWork: UnitOfWork;
  readonly outbox: OutboxRepository;
  /** What each consumer processed, so a replay skips them (#59). */
  readonly processed: ProcessedEventRepository;
  readonly jobs: JobQueue;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Told which streams have new events once they are numbered, for realtime (#23). */
  readonly hub: RealtimeHub;
  readonly subscriptions: readonly EventSubscription[];
  /** Events per pass. Default 100. */
  readonly batchSize?: number;
}

/**
 * Moves committed events from the outbox to their consumers. A pass numbers pending events in
 * their streams, tells the realtime hub which streams moved, enqueues one job per interested
 * consumer (keyed by the event id, so a repeat is refused), then marks the events relayed. If a
 * pass dies halfway, the next one finds the same events, already numbered, and hints and enqueues
 * them again harmlessly.
 *
 * Realtime streams read the outbox directly rather than through a queue, so a change reaches open
 * tabs as soon as it is numbered. A hint that cannot be sent is logged and the pass goes on: the
 * streams catch up at their heartbeat.
 */
export class OutboxRelay {
  readonly #deps: OutboxRelayDeps;
  readonly #batchSize: number;

  constructor(deps: OutboxRelayDeps) {
    this.#deps = deps;
    this.#batchSize = deps.batchSize ?? 100;
  }

  /** Relays one batch and returns how many events it relayed (0 when there were none). */
  async relayOnce(): Promise<number> {
    const { unitOfWork, outbox, jobs, clock, logger, subscriptions } = this.#deps;
    const events = await unitOfWork.run(() => outbox.sequencePending(this.#batchSize, clock.now()));
    if (events.length === 0) return 0;
    await this.#hint(events);

    let enqueued = 0;
    for (const event of events) {
      for (const subscription of subscriptions) {
        if (!wants(subscription, event.type)) continue;
        // The job continues the trace of the request that recorded the event (#59).
        const id = await jobs.enqueue(
          subscription.queue,
          { eventId: event.id },
          { key: event.id, traceParent: event.traceParent },
        );
        if (id !== null) enqueued += 1;
      }
    }
    const ids = events.map((event) => event.id);
    await unitOfWork.run(() => outbox.markRelayed(ids, clock.now()));
    logger.debug({ events: events.length, jobs: enqueued }, 'outbox events relayed');
    return events.length;
  }

  /**
   * Sends a relayed event again to every consumer that wants it and hasn't processed it (#59), for
   * an operator (`pnpm ops:replay-event`), once whatever made its delivery fail for good is fixed.
   * Consumers that processed it are skipped, and a consumer records what it processes in the same
   * unit as its changes, so a replay never applies an event twice.
   *
   * @throws NotFound `event_not_found` for an event never recorded, or deleted 30 days after it
   *   was relayed
   * @throws InvalidState `event_not_relayed` before the relay has handed it out: it will
   */
  async replay(eventId: string): Promise<EventReplay> {
    const { outbox, processed, jobs, clock, subscriptions } = this.#deps;
    const event = await outbox.get(eventId);
    if (event === null) {
      throw new NotFound(
        'event_not_found',
        'No such event. Relayed events are deleted after 30 days.',
      );
    }
    if (event.relayedAt === null) {
      throw new InvalidState(
        'event_not_relayed',
        "The relay hasn't handed this event to its consumers yet. It will.",
      );
    }
    const sent: string[] = [];
    const done: string[] = [];
    for (const subscription of subscriptions) {
      if (!wants(subscription, event.type)) continue;
      if (await processed.isProcessed(subscription.consumer, event.id)) {
        done.push(subscription.consumer);
        continue;
      }
      // A key of its own: the first delivery's key stays taken while pg-boss keeps that job.
      await jobs.enqueue(
        subscription.queue,
        { eventId: event.id },
        {
          key: `${event.id}:replay:${clock.now().toISOString()}`,
          traceParent: event.traceParent,
        },
      );
      sent.push(subscription.consumer);
    }
    return { eventId: event.id, type: event.type, sent, processed: done };
  }

  async #hint(events: readonly OutboxEvent[]): Promise<void> {
    const streams = new Set(events.flatMap((event) => event.positions.map(({ stream }) => stream)));
    try {
      await this.#deps.hub.publish([...streams]);
    } catch (error) {
      this.#deps.logger.warn(
        { streams: streams.size, err: error instanceof Error ? error.message : String(error) },
        'realtime hint not sent',
      );
    }
  }
}

function wants(subscription: EventSubscription, type: string): boolean {
  return subscription.types === '*' || subscription.types.includes(type);
}
