import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import { NOTIFICATION_CREATED, NOTIFYING_EVENT_TYPES } from '../domain/notifications.js';
import { MemoryProcessedEventRepository } from '../repositories/memory/outbox.js';
import type { NotificationService } from '../services/notifications.js';
import { EventConsumption } from '../services/events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { consumerJob } from './consumers.js';
import { EVENT_CONSUMERS } from './index.js';
import { notificationsConsumer } from './notifications.js';

describe('notificationsConsumer', () => {
  it('hands the events that notify to the notification center, and never its own', async () => {
    const deliver = vi.fn(() => Promise.resolve({ notified: 1, emailed: 0, forgotten: 0 }));
    const event = { type: 'message.posted' } as NumberedEvent;

    await notificationsConsumer.handle(
      event,
      stubJobServices({ notifications: { deliver } as unknown as NotificationService }),
    );

    expect(deliver).toHaveBeenCalledWith(event);
    expect(notificationsConsumer.types).toEqual(NOTIFYING_EVENT_TYPES);
    expect(notificationsConsumer.types).not.toContain(NOTIFICATION_CREATED);
    expect(EVENT_CONSUMERS).toContain(notificationsConsumer);
  });

  it('notifies once for a mention its job delivers twice', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    const identity = createMemoryIdentity({ clock, ids, logger });
    const memory = createMemoryProjects(identity, { clock, ids, logger });
    const signIn = async (name: string) => {
      const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
      if (!result.ok) throw new Error(`could not sign ${name} in`);
      return result.actor;
    };
    const [ada, grace] = [await signIn('ada'), await signIn('grace')];
    const user = await identity.users.get(grace.userId);
    await identity.profiles.updateProfile(grace, user!.version, { handle: 'grace' });
    const { project } = await memory.projects.create(ada, { title: 'Spring launch' });
    await addMember(memory, project.id, grace.userId);
    const [channel] = await memory.chat.channels(ada, project.id);
    await memory.chat.post(ada, project.id, channel!.channel.id, { body: 'Cut 2 is up, @grace' });
    const pending = await identity.unitOfWork.run(() =>
      identity.outbox.sequencePending(100, clock.now()),
    );
    const posted = pending.find(({ type }) => type === 'message.posted');
    const services = stubJobServices({
      notifications: memory.notifications,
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
      name: 'events.notifications',
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    const job = consumerJob(notificationsConsumer);
    await job.handle({ eventId: posted!.id }, context, services);
    await job.handle({ eventId: posted!.id }, { ...context, id: 'job-2' }, services);

    const page = await memory.notifications.list(grace);
    expect(page.items.map(({ notification }) => notification.type)).toEqual(['mentioned']);
    expect(await memory.mail.email.mailbox()).toHaveLength(1);
  });
});
