import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import { MemoryProcessedEventRepository } from '../repositories/memory/outbox.js';
import type { ActivityService } from '../services/activity.js';
import { EventConsumption } from '../services/events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { createMemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { activityConsumer } from './activity.js';
import { consumerJob } from './consumers.js';
import { EVENT_CONSUMERS } from './index.js';

describe('activityConsumer', () => {
  it('hands every event to the activity feed', async () => {
    const record = vi.fn(() => Promise.resolve('recorded' as const));
    const event = { type: 'terms.proposed' } as NumberedEvent;

    await activityConsumer.handle(
      event,
      stubJobServices({ activity: { record } as unknown as ActivityService }),
    );

    expect(record).toHaveBeenCalledWith(event);
    expect(activityConsumer.types).toBe('*');
    expect(EVENT_CONSUMERS).toContain(activityConsumer);
  });

  it('adds one entry for an event its job delivers twice', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    const identity = createMemoryIdentity({ clock, ids, logger });
    const memory = createMemoryProjects(identity, { clock, ids, logger });
    const signedIn = await identity.identity.authenticate(new Headers(signedInAs('ada')));
    if (!signedIn.ok) throw new Error('could not sign ada in');
    const { project } = await memory.projects.create(signedIn.actor, { title: 'Spring launch' });
    const [created] = await identity.unitOfWork.run(() =>
      identity.outbox.sequencePending(10, clock.now()),
    );
    const services = stubJobServices({
      activity: memory.activity,
      events: new EventConsumption({
        unitOfWork: identity.unitOfWork,
        outbox: identity.outbox,
        processed: new MemoryProcessedEventRepository(identity.store, identity.unitOfWork),
        clock,
        logger,
      }),
    });
    const context = {
      id: 'job-1',
      name: 'events.activity',
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    const job = consumerJob(activityConsumer);
    await job.handle({ eventId: created!.id }, context, services);
    await job.handle({ eventId: created!.id }, { ...context, id: 'job-2' }, services);

    const page = await memory.activity.list(signedIn.actor, project.id);
    expect(page.items.map(({ activity }) => [activity.id, activity.type])).toEqual([
      [created!.id, 'project.created'],
    ]);
  });
});
