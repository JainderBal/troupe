import { z } from 'zod';
import type { NumberedEvent } from '../domain/events.js';
import type { EventSubscription } from '../services/outbox-relay.js';
import { type DefinedJob, defineJob } from './definition.js';
import type { JobServices } from './services.js';

/**
 * Something that reacts to committed events: the activity feed, realtime updates,
 * notifications. Each consumer gets its own job queue, `events.<name>`, so one that fails or
 * falls behind never holds up another.
 */
export interface EventConsumer {
  /** Lowercase letters and dashes, for example `activity`. */
  readonly name: string;
  /** The event types it handles, or `*` for every type. */
  readonly types: readonly string[] | '*';
  /**
   * Runs in a unit of work together with the record that this consumer processed the event, so
   * it must do database work only (external calls go to their own jobs). It must filter by the
   * event's audience: private data never reaches anyone outside it.
   */
  readonly handle: (event: NumberedEvent, services: JobServices) => Promise<void>;
}

export function consumerQueue(consumer: Pick<EventConsumer, 'name'>): string {
  return `events.${consumer.name}`;
}

/** The job that delivers events to `consumer`. Its payload is the event id only. */
export function consumerJob(consumer: EventConsumer): DefinedJob {
  return defineJob({
    name: consumerQueue(consumer),
    attempts: 5,
    retryDelaySeconds: 5,
    timeoutSeconds: 60,
    // Consumers write to the database only, in milliseconds, so they take a backlog ten at a
    // time instead of one event per poll (#113).
    batchSize: 10,
    payload: z.object({ eventId: z.uuid() }),
    run: async ({ eventId }, _job, services) => {
      await services.events.consume(consumer.name, eventId, (event) =>
        consumer.handle(event, services),
      );
    },
  });
}

/** What the relay needs to know about `consumer`. */
export function subscriptionOf(consumer: EventConsumer): EventSubscription {
  return { consumer: consumer.name, queue: consumerQueue(consumer), types: consumer.types };
}
