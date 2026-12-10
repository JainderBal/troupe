import { describe, expect, it, vi } from 'vitest';
import { InvalidEvent } from '../domain/events.js';
import {
  MemoryOutboxRepository,
  MemoryProcessedEventRepository,
} from '../repositories/memory/outbox.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryTable } from '../repositories/memory/table.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { UnitOfWorkRequiredError } from '../repositories/unit-of-work.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { createRecordingTelemetry } from '../testing/telemetry.js';
import { EventConsumption, EventRecorder } from './events.js';

function setup() {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  const outbox = new MemoryOutboxRepository(store, uow);
  const processed = new MemoryProcessedEventRepository(store, uow);
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const ids = new SequentialIds();
  const logger = new MemoryLogger();
  const recorder = new EventRecorder({ outbox, ids, clock });
  const consumption = new EventConsumption({ unitOfWork: uow, outbox, processed, clock, logger });
  return { store, uow, outbox, recorder, consumption, logger, ids };
}

const projectId = '00000000-0000-7000-8000-0000000000aa';

describe('EventRecorder', () => {
  it('gives each event an id and the time, and appends them in the unit', async () => {
    const { uow, outbox, recorder } = setup();
    const [created, invited] = await uow.run(() =>
      recorder.record(
        {
          type: 'task.created',
          projectId,
          actor: { userId: 'user-1', via: 'web' },
          audience: { kind: 'members' },
          payload: { taskId: 't1' },
        },
        {
          type: 'invitation.sent',
          projectId: null,
          actor: { userId: 'user-1', via: 'claude_code' },
          audience: { kind: 'users', userIds: ['user-2'] },
        },
      ),
    );
    expect(created).toEqual({
      id: '00000000-0000-7000-8000-000000000001',
      type: 'task.created',
      projectId,
      actorId: 'user-1',
      via: 'web',
      audience: { kind: 'members' },
      payload: { taskId: 't1' },
      occurredAt: new Date('2026-02-01T10:00:00.000Z'),
    });
    expect(invited).toMatchObject({ actorId: 'user-1', via: 'claude_code', payload: {} });
    expect(await outbox.get(created?.id ?? '')).toMatchObject({ type: 'task.created' });
  });

  it('keeps the trace an event was recorded in, for the jobs that deliver it (#59)', async () => {
    const { uow, outbox, ids } = setup();
    const { telemetry } = createRecordingTelemetry();
    const recorder = new EventRecorder({
      outbox,
      ids,
      clock: new FixedClock('2026-02-01T10:00:00.000Z'),
      telemetry,
    });
    const event = {
      type: 'task.created',
      projectId,
      actor: { userId: 'user-1', via: 'web' },
      audience: { kind: 'members' },
    } as const;

    const [traced, traceParent] = await telemetry.span('POST /tasks', {}, async () => {
      const [recorded] = await uow.run(() => recorder.record(event));
      return [recorded, telemetry.traceParent()] as const;
    });
    const [untraced] = await uow.run(() => recorder.record(event));

    expect(traceParent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect((await outbox.get(traced?.id ?? ''))?.traceParent).toBe(traceParent);
    expect((await outbox.get(untraced?.id ?? ''))?.traceParent).toBeNull();
  });

  it('refuses malformed events, and recording outside a unit', async () => {
    const { uow, recorder } = setup();
    const bad = {
      type: 'created',
      projectId,
      actor: { userId: 'user-1', via: 'web' },
      audience: { kind: 'members' },
    } as const;
    await expect(uow.run(() => recorder.record(bad))).rejects.toBeInstanceOf(InvalidEvent);
    await expect(recorder.record({ ...bad, type: 'task.created' })).rejects.toBeInstanceOf(
      UnitOfWorkRequiredError,
    );
  });
});

describe('EventConsumption', () => {
  async function recorded() {
    const harness = setup();
    const [event] = await harness.uow.run(() =>
      harness.recorder.record({
        type: 'task.created',
        projectId,
        actor: { userId: 'user-1', via: 'web' },
        audience: { kind: 'members' },
      }),
    );
    if (!event) throw new Error('no event recorded');
    return { ...harness, event };
  }

  it('hands an event to a consumer once, however often it is delivered', async () => {
    const { consumption, event, logger } = await recorded();
    const handle = vi.fn(() => Promise.resolve());
    expect(await consumption.consume('activity', event.id, handle)).toBe('processed');
    expect(await consumption.consume('activity', event.id, handle)).toBe('duplicate');
    expect(await consumption.consume('notifications', event.id, handle)).toBe('processed');
    expect(handle).toHaveBeenCalledTimes(2);
    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({ id: event.id, type: 'task.created' }),
    );
    expect(logger.find('event skipped')?.fields).toEqual({
      consumer: 'activity',
      eventId: event.id,
      outcome: 'duplicate',
    });
  });

  it('rolls back a failed handler with its processed record, so the retry runs it again', async () => {
    const { consumption, event, store } = await recorded();
    const effects = new MemoryTable<{ id: string }>(store, 'effects');
    let attempt = 0;
    const handle = () => {
      attempt += 1;
      effects.insert({ id: `effect-${attempt}` });
      return attempt === 1 ? Promise.reject(new Error('handler failed')) : Promise.resolve();
    };
    await expect(consumption.consume('activity', event.id, handle)).rejects.toThrow(
      'handler failed',
    );
    expect(effects.all()).toEqual([]);
    expect(await consumption.consume('activity', event.id, handle)).toBe('processed');
    expect(effects.all()).toEqual([{ id: 'effect-2' }]);
  });

  it('skips an event that is gone', async () => {
    const { consumption, ids } = setup();
    const handle = vi.fn(() => Promise.resolve());
    expect(await consumption.consume('activity', ids.next(), handle)).toBe('missing');
    expect(handle).not.toHaveBeenCalled();
  });
});
