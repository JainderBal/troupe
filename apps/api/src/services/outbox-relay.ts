import type { Clock } from '../ports/clock.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { RealtimeHub } from '../ports/realtime.js';
import type { OutboxEvent, OutboxRepository } from '../repositories/outbox.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';

/** One consumer's interest: the job queue that delivers to it and the event types it wants. */
export interface EventSubscription {
  readonly queue: string;
  readonly types: readonly string[] | '*';
}

export interface OutboxRelayDeps {
  readonly unitOfWork: UnitOfWork;
  readonly outbox: OutboxRepository;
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
        if (subscription.types !== '*' && !subscription.types.includes(event.type)) continue;
        const id = await jobs.enqueue(subscription.queue, { eventId: event.id }, { key: event.id });
        if (id !== null) enqueued += 1;
      }
    }
    const ids = events.map((event) => event.id);
    await unitOfWork.run(() => outbox.markRelayed(ids, clock.now()));
    logger.debug({ events: events.length, jobs: enqueued }, 'outbox events relayed');
    return events.length;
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
