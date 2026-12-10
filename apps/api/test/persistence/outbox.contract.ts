import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DomainEvent } from '../../src/domain/events.js';
import type { OutboxRepository, ProcessedEventRepository } from '../../src/repositories/outbox.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import { SequentialIds } from '../../src/testing/sequential-ids.js';

export interface OutboxHarness {
  readonly outbox: OutboxRepository;
  readonly processed: ProcessedEventRepository;
  readonly uow: UnitOfWork;
}

/** The contract every outbox version passes. `create` returns an empty outbox for each test. */
export function outboxContract(name: string, create: () => Promise<OutboxHarness>): void {
  describe(`OutboxRepository contract (${name})`, () => {
    let outbox: OutboxRepository;
    let processed: ProcessedEventRepository;
    let uow: UnitOfWork;
    let ids: SequentialIds;
    const at = new Date('2026-02-01T10:00:00.000Z');
    const later = new Date('2026-02-01T10:05:00.000Z');
    const P1 = randomUUID();
    const P2 = randomUUID();

    beforeEach(async () => {
      ({ outbox, processed, uow } = await create());
      ids = new SequentialIds();
    });

    function event(overrides: Partial<DomainEvent> = {}): DomainEvent {
      return {
        id: ids.next(),
        type: 'task.created',
        projectId: P1,
        actorId: 'user-1',
        via: 'web',
        audience: { kind: 'members' },
        payload: { taskId: 'task-1', title: 'Cut the trailer' },
        occurredAt: at,
        ...overrides,
      };
    }

    const append = (...events: DomainEvent[]) => uow.run(() => outbox.append(events));
    const sequence = (limit = 100) => uow.run(() => outbox.sequencePending(limit, later));

    it('refuses to append, number or mark processed outside a unit of work', async () => {
      await expect(outbox.append([event()])).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await expect(outbox.sequencePending(10, at)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await expect(processed.markProcessed('activity', ids.next(), at)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
    });

    it('keeps the events of a unit that rolls back out of the outbox', async () => {
      const kept = event();
      const lost = event();
      await append(kept);
      await expect(
        uow.run(async () => {
          await outbox.append([lost]);
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');

      expect((await sequence()).map((e) => e.id)).toEqual([kept.id]);
      expect(await outbox.get(lost.id)).toBeNull();
    });

    it('numbers each stream from 1 without gaps, in append order', async () => {
      const [a, b, c, d] = [event(), event({ projectId: P2 }), event(), event()];
      await append(a, b);
      await append(c, d);

      const numbered = await sequence();
      expect(numbered.map((e) => [e.id, e.positions])).toEqual([
        [a.id, [{ stream: `project:${P1}`, sequence: 1 }]],
        [b.id, [{ stream: `project:${P2}`, sequence: 1 }]],
        [c.id, [{ stream: `project:${P1}`, sequence: 2 }]],
        [d.id, [{ stream: `project:${P1}`, sequence: 3 }]],
      ]);
      expect(numbered[0]).toEqual({
        ...a,
        positions: numbered[0]?.positions,
        relayedAt: null,
        traceParent: null,
      });
    });

    it('numbers an event for named users in each of their streams too', async () => {
      const lane = event({ audience: { kind: 'users', userIds: ['user-2', 'user-3'] } });
      const invite = event({ projectId: null, audience: { kind: 'users', userIds: ['user-2'] } });
      await append(lane, invite);

      const numbered = await sequence();
      expect(numbered.map((e) => e.positions)).toEqual([
        [
          { stream: `project:${P1}`, sequence: 1 },
          { stream: 'user:user-2', sequence: 1 },
          { stream: 'user:user-3', sequence: 1 },
        ],
        [{ stream: 'user:user-2', sequence: 2 }],
      ]);
    });

    it('returns numbered events again until they are relayed, without renumbering them', async () => {
      const [a, b] = [event(), event()];
      await append(a, b);
      const first = await sequence();
      expect(await sequence()).toEqual(first);

      await outbox.markRelayed([a.id], later);
      await append(event());
      const next = await sequence();
      expect(next.map((e) => [e.id === b.id, e.positions[0]?.sequence])).toEqual([
        [true, 2],
        [false, 3],
      ]);
      expect((await outbox.get(a.id))?.relayedAt).toEqual(later);
      await outbox.markRelayed([], later);
    });

    it('numbers at most `limit` events a pass, oldest first', async () => {
      const events = [event(), event(), event()];
      await append(...events);
      expect((await sequence(2)).map((e) => e.id)).toEqual([events[0]?.id, events[1]?.id]);
      await outbox.markRelayed(
        events.slice(0, 2).map((e) => e.id),
        later,
      );
      const last = await sequence(2);
      expect(last.map((e) => [e.id, e.positions[0]?.sequence])).toEqual([[events[2]?.id, 3]]);
    });

    it('loads an event with its positions, before and after numbering', async () => {
      const a = event({ via: 'claude_code' });
      const b = event({ via: 'system' });
      await append(a, b);
      expect(await outbox.get(a.id)).toEqual({
        ...a,
        positions: [],
        relayedAt: null,
        traceParent: null,
      });
      expect(await outbox.get(b.id)).toMatchObject({ via: 'system' });
      await sequence();
      expect((await outbox.get(a.id))?.positions).toEqual([
        { stream: `project:${P1}`, sequence: 1 },
      ]);
      expect(await outbox.get(ids.next())).toBeNull();
    });

    it('keeps the trace each event was recorded in, for the jobs that deliver it (#59)', async () => {
      const traced = event();
      const traceParent = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
      await uow.run(() => outbox.append([traced], traceParent));
      await append(event());
      expect((await outbox.get(traced.id))?.traceParent).toBe(traceParent);
      expect((await sequence()).map((e) => e.traceParent)).toEqual([traceParent, null]);
    });

    it('counts the events waiting for the relay, and since when (#59)', async () => {
      expect(await outbox.pending()).toEqual({ count: 0, oldestAt: null });
      const early = event({ occurredAt: at });
      const late = event({ occurredAt: later });
      await append(late, early);
      expect(await outbox.pending()).toEqual({ count: 2, oldestAt: at });
      await sequence();
      await outbox.markRelayed([early.id], later);
      expect(await outbox.pending()).toEqual({ count: 1, oldestAt: later });
    });

    it('knows which consumer processed which event (#59)', async () => {
      const a = event();
      await append(a);
      expect(await processed.isProcessed('activity', a.id)).toBe(false);
      await uow.run(() => processed.markProcessed('activity', a.id, later));
      expect(await processed.isProcessed('activity', a.id)).toBe(true);
      expect(await processed.isProcessed('notifications', a.id)).toBe(false);
    });

    it('reads a stream after a number, in order, with a limit', async () => {
      const events = [event(), event({ projectId: P2 }), event(), event()];
      await append(...events);
      await sequence();

      const stream = `project:${P1}`;
      const all = await outbox.readStream(stream, 0, 10);
      expect(all.map((entry) => [entry.sequence, entry.event.id])).toEqual([
        [1, events[0]?.id],
        [2, events[2]?.id],
        [3, events[3]?.id],
      ]);
      expect(all[0]?.event).toEqual(events[0]);
      const after = await outbox.readStream(stream, 1, 1);
      expect(after.map((entry) => entry.sequence)).toEqual([2]);
      expect(await outbox.readStream('project:nobody', 0, 10)).toEqual([]);
    });

    it("knows each stream's last number, given out only once events are numbered", async () => {
      const lane = event({ audience: { kind: 'users', userIds: ['user-7'] } });
      expect(await outbox.streamHead(`project:${P1}`)).toBe(0);
      await append(event(), lane, event({ projectId: P2 }));
      expect(await outbox.streamHead(`project:${P1}`)).toBe(0);

      await sequence();
      expect(await outbox.streamHead(`project:${P1}`)).toBe(2);
      expect(await outbox.streamHead(`project:${P2}`)).toBe(1);
      expect(await outbox.streamHead('user:user-7')).toBe(1);
      expect(await outbox.streamHead('user:nobody')).toBe(0);
    });

    it('purges events relayed before a time and keeps numbering after them', async () => {
      const [old, recent, pending] = [event(), event(), event()];
      await append(old, recent, pending);
      await sequence();
      await outbox.markRelayed([old.id], at);
      await outbox.markRelayed([recent.id], later);

      expect(await outbox.purgeRelayed(new Date('2026-02-01T10:01:00.000Z'))).toBe(1);
      expect(await outbox.get(old.id)).toBeNull();
      expect(await outbox.get(recent.id)).not.toBeNull();
      expect(await outbox.get(pending.id)).not.toBeNull();
      expect(
        (await outbox.readStream(`project:${P1}`, 0, 10)).map((entry) => entry.sequence),
      ).toEqual([2, 3]);

      await append(event());
      const next = await sequence();
      expect(next.map((e) => e.positions[0]?.sequence)).toEqual([3, 4]);
    });

    it('records an event as processed once per consumer', async () => {
      const id = ids.next();
      const mark = (consumer: string) => uow.run(() => processed.markProcessed(consumer, id, at));
      expect(await mark('activity')).toBe(true);
      expect(await mark('activity')).toBe(false);
      expect(await mark('notifications')).toBe(true);

      await expect(
        uow.run(async () => {
          await processed.markProcessed('realtime', id, at);
          throw new Error('the consumer failed');
        }),
      ).rejects.toThrow('the consumer failed');
      expect(await mark('realtime')).toBe(true);
    });

    it('purges processed records made before a time', async () => {
      const [first, second] = [ids.next(), ids.next()];
      await uow.run(() => processed.markProcessed('activity', first, at));
      await uow.run(() => processed.markProcessed('activity', second, later));
      expect(await processed.purgeBefore(new Date('2026-02-01T10:01:00.000Z'))).toBe(1);
      expect(await uow.run(() => processed.markProcessed('activity', first, later))).toBe(true);
      expect(await uow.run(() => processed.markProcessed('activity', second, later))).toBe(false);
    });
  });
}
