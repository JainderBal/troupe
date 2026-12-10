import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '../domain/events.js';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import { MemoryRealtimeHub } from '../infra/memory-realtime-hub.js';
import type { EnqueueOptions, JobPayload, QueueSpec } from '../ports/jobs.js';
import {
  MemoryOutboxRepository,
  MemoryProcessedEventRepository,
} from '../repositories/memory/outbox.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { type EventSubscription, OutboxRelay } from './outbox-relay.js';

const spec = (name: string): QueueSpec => ({
  name,
  attempts: 1,
  retryDelaySeconds: 1,
  timeoutSeconds: 10,
});

function setup(subscriptions: readonly EventSubscription[], batchSize?: number) {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  const outbox = new MemoryOutboxRepository(store, uow);
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const ids = new SequentialIds();
  const logger = new MemoryLogger();
  const jobs = new MemoryJobQueue({
    clock,
    ids: new SequentialIds(),
    logger,
    queues: subscriptions.map((subscription) => spec(subscription.queue)),
  });
  const hub = new MemoryRealtimeHub(logger);
  const hints: string[][] = [];
  hub.subscribe((streams) => hints.push([...streams]));
  const processed = new MemoryProcessedEventRepository(store, uow);
  const relay = new OutboxRelay({
    unitOfWork: uow,
    outbox,
    processed,
    jobs,
    clock,
    logger,
    hub,
    subscriptions,
    batchSize,
  });
  const event = (type = 'task.created'): DomainEvent => ({
    id: ids.next(),
    type,
    projectId: '00000000-0000-7000-8000-0000000000aa',
    actorId: 'user-1',
    via: 'web',
    audience: { kind: 'members' },
    payload: {},
    occurredAt: clock.now(),
  });
  const append = (...events: DomainEvent[]) => uow.run(() => outbox.append(events));
  return { uow, outbox, processed, clock, jobs, relay, event, append, logger, hub, hints };
}

describe('OutboxRelay', () => {
  it('enqueues one job per interested consumer, keyed by the event, and marks events relayed', async () => {
    const { relay, jobs, outbox, event, append } = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
      { consumer: 'notifications', queue: 'events.notifications', types: ['task.assigned'] },
    ]);
    const [created, assigned] = [event('task.created'), event('task.assigned')];
    await append(created, assigned);

    expect(await relay.relayOnce()).toBe(2);
    expect(jobs.jobs.map((job) => [job.name, job.payload, job.key])).toEqual([
      ['events.activity', { eventId: created.id }, created.id],
      ['events.activity', { eventId: assigned.id }, assigned.id],
      ['events.notifications', { eventId: assigned.id }, assigned.id],
    ]);
    expect((await outbox.get(created.id))?.relayedAt).toEqual(new Date('2026-02-01T10:00:00.000Z'));
    expect(await relay.relayOnce()).toBe(0);
  });

  it('never relays the events of a unit that rolled back', async () => {
    const { relay, jobs, outbox, event, uow } = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
    ]);
    await expect(
      uow.run(async () => {
        await outbox.append([event()]);
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    expect(await relay.relayOnce()).toBe(0);
    expect(jobs.jobs).toEqual([]);
  });

  it('finishes a pass that died after numbering, without numbering or enqueuing twice', async () => {
    const { relay, jobs, outbox, event, append } = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
    ]);
    const first = event();
    await append(first);
    const enqueue = jobs.enqueue.bind(jobs);
    let failing = true;
    jobs.enqueue = (name: string, payload: JobPayload, options?: EnqueueOptions) =>
      failing ? Promise.reject(new Error('queue down')) : enqueue(name, payload, options);
    await expect(relay.relayOnce()).rejects.toThrow('queue down');
    expect((await outbox.get(first.id))?.relayedAt).toBeNull();

    failing = false;
    const second = event();
    await append(second);
    expect(await relay.relayOnce()).toBe(2);
    expect((await outbox.get(first.id))?.positions).toEqual([
      { stream: 'project:00000000-0000-7000-8000-0000000000aa', sequence: 1 },
    ]);
    expect(jobs.jobs.map((job) => job.key)).toEqual([first.id, second.id]);
  });

  it('counts a job the queue already had as relayed, without a second job', async () => {
    const { relay, jobs, event, append, logger } = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
    ]);
    const first = event();
    await jobs.enqueue('events.activity', { eventId: first.id }, { key: first.id });
    await append(first);
    expect(await relay.relayOnce()).toBe(1);
    expect(jobs.jobs).toHaveLength(1);
    expect(logger.find('outbox events relayed')?.fields).toEqual({ events: 1, jobs: 0 });
  });

  it('tells the realtime hub which streams have new events, once a pass has numbered them', async () => {
    const { relay, event, append, hints } = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
    ]);
    const lane: DomainEvent = { ...event(), audience: { kind: 'users', userIds: ['user-7'] } };
    await append(event(), lane, event());

    expect(hints).toEqual([]);
    await relay.relayOnce();
    expect(hints).toEqual([['project:00000000-0000-7000-8000-0000000000aa', 'user:user-7']]);
    await relay.relayOnce();
    expect(hints).toHaveLength(1);
  });

  it('relays on when the hint cannot be sent: streams catch up at their heartbeat', async () => {
    const { relay, jobs, outbox, event, append, hub, logger } = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
    ]);
    hub.publish = () => Promise.reject(new Error('database gone'));
    const created = event();
    await append(created);

    expect(await relay.relayOnce()).toBe(1);
    expect(jobs.jobs).toHaveLength(1);
    expect((await outbox.get(created.id))?.relayedAt).not.toBeNull();
    expect(logger.find('realtime hint not sent')).toMatchObject({
      level: 'warn',
      fields: { streams: 1, err: 'database gone' },
    });
  });

  it("replays a relayed event to the consumers that haven't processed it, in its trace (#59)", async () => {
    const t = setup([
      { consumer: 'activity', queue: 'events.activity', types: '*' },
      { consumer: 'notifications', queue: 'events.notifications', types: ['task.assigned'] },
      { consumer: 'digest', queue: 'events.digest', types: ['task.created'] },
    ]);
    const assigned = t.event('task.assigned');
    const traceParent = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
    await t.uow.run(() => t.outbox.append([assigned], traceParent));
    await t.relay.relayOnce();
    await t.uow.run(() => t.processed.markProcessed('activity', assigned.id, t.clock.now()));
    t.clock.advance({ minutes: 5 });

    expect(await t.relay.replay(assigned.id)).toEqual({
      eventId: assigned.id,
      type: 'task.assigned',
      sent: ['notifications'],
      processed: ['activity'],
    });
    expect(t.jobs.jobs.map((job) => [job.name, job.key, job.traceParent])).toEqual([
      ['events.activity', assigned.id, traceParent],
      ['events.notifications', assigned.id, traceParent],
      ['events.notifications', `${assigned.id}:replay:2026-02-01T10:05:00.000Z`, traceParent],
    ]);
  });

  it("refuses to replay an event it doesn't have, or hasn't relayed yet (#59)", async () => {
    const t = setup([{ consumer: 'activity', queue: 'events.activity', types: '*' }]);
    const waiting = t.event();
    await t.append(waiting);

    await expect(t.relay.replay(t.event().id)).rejects.toMatchObject({ code: 'event_not_found' });
    await expect(t.relay.replay(waiting.id)).rejects.toMatchObject({ code: 'event_not_relayed' });
    expect(t.jobs.jobs).toEqual([]);
  });

  it('relays at most a batch per pass', async () => {
    const { relay, event, append } = setup([], 2);
    await append(event(), event(), event());
    expect(await relay.relayOnce()).toBe(2);
    expect(await relay.relayOnce()).toBe(1);
    expect(await relay.relayOnce()).toBe(0);
  });
});
