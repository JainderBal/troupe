import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { EmailService } from '../services/email/email-service.js';
import type { EventConsumption } from '../services/events.js';
import type { InvitationService } from '../services/invitations.js';
import type { MaintenanceService } from '../services/maintenance.js';
import type { MembershipService } from '../services/memberships.js';
import { consumerJob, consumerQueue, type EventConsumer, subscriptionOf } from './consumers.js';

const EVENT_ID = '00000000-0000-7000-8000-000000000001';

describe('event consumer jobs', () => {
  const consumer: EventConsumer = {
    name: 'activity',
    types: ['task.created'],
    handle: vi.fn(() => Promise.resolve()),
  };

  it('gets a queue of its own, and tells the relay what it wants', () => {
    expect(consumerQueue(consumer)).toBe('events.activity');
    expect(subscriptionOf(consumer)).toEqual({ queue: 'events.activity', types: ['task.created'] });
    expect(consumerJob(consumer)).toMatchObject({ name: 'events.activity', attempts: 5 });
  });

  it('consumes the event once through the event service, handing it to the consumer', async () => {
    const event = { id: EVENT_ID } as NumberedEvent;
    const consume = vi.fn(
      (_consumer: string, _eventId: string, handle: (e: NumberedEvent) => Promise<void>) =>
        handle(event).then(() => 'processed' as const),
    );
    const services = {
      maintenance: {} as MaintenanceService,
      memberships: {} as MembershipService,
      invitations: {} as InvitationService,
      events: { consume } as unknown as EventConsumption,
      email: {} as EmailService,
    };
    const context = {
      id: 'job-1',
      name: 'events.activity',
      attempt: 1,
      signal: new AbortController().signal,
    };

    await consumerJob(consumer).handle({ eventId: EVENT_ID }, context, services);
    expect(consume).toHaveBeenCalledWith('activity', EVENT_ID, expect.any(Function));
    expect(consumer.handle).toHaveBeenCalledWith(event, services);
    await expect(
      consumerJob(consumer).handle({ eventId: 'nope' }, context, services),
    ).rejects.toThrow(/eventId/);
  });
});
