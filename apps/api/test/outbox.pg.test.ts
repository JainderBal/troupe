import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DomainEvent } from '../src/domain/events.js';
import { createPostgresDatabase, type PostgresDatabase } from '../src/infra/db/database.js';
import { PostgresListener } from '../src/infra/db/listener.js';
import {
  OUTBOX_CHANNEL,
  PostgresOutboxRepository,
  PostgresProcessedEventRepository,
} from '../src/infra/db/outbox-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { MemoryJobQueue } from '../src/infra/memory-job-queue.js';
import { MemoryRealtimeHub } from '../src/infra/memory-realtime-hub.js';
import { EventConsumption } from '../src/services/events.js';
import { OutboxRelay } from '../src/services/outbox-relay.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
import { useTestDatabase } from '../src/testing/postgres.js';
import { SequentialIds } from '../src/testing/sequential-ids.js';

const testDatabase = useTestDatabase();
const clock = new FixedClock('2026-02-01T10:00:00.000Z');

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** One "instance": its own pool, unit of work, outbox and relay, like an API or worker process. */
function instance(database: PostgresDatabase) {
  const uow = new PostgresUnitOfWork(database.db, silentLogger);
  const outbox = new PostgresOutboxRepository(uow);
  const relay = new OutboxRelay({
    unitOfWork: uow,
    outbox,
    processed: new PostgresProcessedEventRepository(uow),
    jobs: new MemoryJobQueue({ clock, ids: new SequentialIds(), logger: silentLogger, queues: [] }),
    clock,
    logger: silentLogger,
    hub: new MemoryRealtimeHub(silentLogger),
    subscriptions: [],
    batchSize: 7,
  });
  return { uow, outbox, relay };
}

/** Relays in a loop until producers are done and nothing is left. */
async function relayUntil(relay: OutboxRelay, producing: { done: boolean }): Promise<void> {
  for (;;) {
    const finished = producing.done;
    const relayed = await relay.relayOnce();
    if (relayed === 0 && finished) return;
    if (relayed === 0) await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** The units the stress test runs, half on each instance. */
const UNITS = 40;
/**
 * The units an instance has open at once in the stress test. With its relay's, that is one for
 * each connection of its pool, so no unit waits in line for one: a wait could pass the pool's 5 s
 * and fail the unit while a full test run keeps Postgres busy.
 */
const OPEN_UNITS = 9;

/** Calls `work` with 0 to `count - 1`, `lanes` at a time: each lane takes the next when free. */
async function inLanes(
  lanes: number,
  count: number,
  work: (n: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      while (next < count) {
        const n = next;
        next += 1;
        await work(n);
      }
    }),
  );
}

describe('the outbox in Postgres', () => {
  // Two instances' pools, as two processes have: a connection for each unit open at once, and one
  // for the relay.
  let first: PostgresDatabase;
  let second: PostgresDatabase;
  const P1 = randomUUID();
  const P2 = randomUUID();

  beforeAll(() => {
    const pool = () =>
      createPostgresDatabase({
        url: testDatabase.url,
        logger: silentLogger,
        maxConnections: OPEN_UNITS + 1,
      });
    first = pool();
    second = pool();
  });
  afterAll(async () => {
    await Promise.all([first.close(), second.close()]);
  });
  beforeEach(async () => {
    await testDatabase.database.db.execute(
      sql`truncate outbox_events, outbox_stream_events, outbox_streams, processed_events, contract_samples`,
    );
  });

  function event(overrides: Partial<DomainEvent> = {}): DomainEvent {
    return {
      id: randomUUID(),
      type: 'task.created',
      projectId: P1,
      actorId: 'user-1',
      via: 'web',
      audience: { kind: 'members' },
      payload: {},
      occurredAt: clock.now(),
      ...overrides,
    };
  }

  async function streamSequences(stream: string): Promise<number[]> {
    const result = await testDatabase.database.db.execute<{ sequence: string }>(
      sql`select sequence from outbox_stream_events where stream = ${stream} order by sequence`,
    );
    return result.rows.map((row) => Number(row.sequence));
  }

  it('never notifies, numbers or delivers an event from a unit that rolled back', async () => {
    const heard: string[] = [];
    const listener = new PostgresListener({
      url: testDatabase.url,
      channel: OUTBOX_CHANNEL,
      logger: silentLogger,
      onNotify: (payload) => heard.push(payload),
    });
    await listener.start();
    try {
      const { uow, outbox, relay } = instance(testDatabase.database);
      const kept = event();
      const lost = event();
      await expect(
        uow.run(async () => {
          await outbox.append([lost]);
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      await uow.run(() => outbox.append([kept]));

      await expect.poll(() => heard).toEqual([kept.id]);
      expect(await relay.relayOnce()).toBe(1);
      expect(await outbox.get(lost.id)).toBeNull();
      expect(await streamSequences(`project:${P1}`)).toEqual([1]);
    } finally {
      await listener.stop();
    }
  });

  it('numbers events in commit order, not insert order', async () => {
    const { uow, outbox } = instance(testDatabase.database);
    const early = event();
    const late = event();
    const inserted = gate();
    const release = gate();

    // `early` is inserted first, but its unit commits after `late`'s.
    const slowUnit = uow.run(async () => {
      await outbox.append([early]);
      inserted.open();
      await release.opened;
    });
    await inserted.opened;
    await uow.run(() => outbox.append([late]));

    const firstPass = await uow.run(() => outbox.sequencePending(100, clock.now()));
    expect(firstPass.map((e) => [e.id, e.positions[0]?.sequence])).toEqual([[late.id, 1]]);
    await outbox.markRelayed([late.id], clock.now());

    release.open();
    await slowUnit;
    const secondPass = await uow.run(() => outbox.sequencePending(100, clock.now()));
    expect(secondPass.map((e) => [e.id, e.positions[0]?.sequence])).toEqual([[early.id, 2]]);
  });

  it('keeps every stream gap-free while many units append and two relays run at once', async () => {
    const a = instance(first);
    const b = instance(second);
    const producing = { done: false };
    const relays = Promise.all([relayUntil(a.relay, producing), relayUntil(b.relay, producing)]);

    const produced: DomainEvent[] = [];
    const append = async (index: number) => {
      const { uow, outbox } = index % 2 === 0 ? a : b;
      const events = [
        event({ projectId: index % 3 === 0 ? P2 : P1 }),
        ...(index % 4 === 0
          ? [event({ audience: { kind: 'users', userIds: ['user-2', `user-${index}`] } })]
          : []),
      ];
      await uow.run(() => outbox.append(events));
      produced.push(...events);
    };
    // Each instance appends its half, the even units or the odd ones, OPEN_UNITS at a time.
    const units = Promise.all(
      [0, 1].map((half) => inLanes(OPEN_UNITS, UNITS / 2, (n) => append(2 * n + half))),
    ).finally(() => {
      producing.done = true;
    });
    // Awaited together: a unit that fails still stops the relays, and fails the test on its own.
    await Promise.all([units, relays]);

    const perStream = new Map<string, number>();
    for (const produce of produced) {
      const streams = [`project:${produce.projectId}`];
      if (produce.audience.kind === 'users') {
        streams.push(...produce.audience.userIds.map((userId) => `user:${userId}`));
      }
      for (const stream of streams) perStream.set(stream, (perStream.get(stream) ?? 0) + 1);
    }
    for (const [stream, count] of perStream) {
      expect(await streamSequences(stream)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    }
    const unrelayed = await testDatabase.database.db.execute<{ count: number }>(
      sql`select count(*)::int as count from outbox_events where relayed_at is null`,
    );
    expect(unrelayed.rows[0]?.count).toBe(0);
  });

  it('numbers dependent events in the order they happened, while relays run', async () => {
    const a = instance(first);
    const b = instance(second);
    const producing = { done: false };
    const relays = Promise.all([relayUntil(a.relay, producing), relayUntil(b.relay, producing)]);

    const chain: DomainEvent[] = [];
    for (let step = 0; step < 15; step += 1) {
      // Each unit starts after the previous one committed, alternating between instances.
      const { uow, outbox } = step % 2 === 0 ? a : b;
      const next = event({ projectId: P2, payload: { step } });
      await uow.run(() => outbox.append([next]));
      chain.push(next);
    }
    producing.done = true;
    await relays;

    const entries = await a.outbox.readStream(`project:${P2}`, 0, 100);
    expect(entries.map((entry) => entry.event.id)).toEqual(chain.map((e) => e.id));
    expect(entries.map((entry) => entry.sequence)).toEqual(chain.map((_, i) => i + 1));
  });

  it('applies a redelivered event once, even when deliveries overlap', async () => {
    const { uow, outbox } = instance(testDatabase.database);
    const consumption = new EventConsumption({
      unitOfWork: uow,
      outbox,
      processed: new PostgresProcessedEventRepository(uow),
      clock,
      logger: silentLogger,
    });
    const recorded = event();
    await uow.run(() => outbox.append([recorded]));

    // The side effect: a row in a table, written with the processed record.
    const handle = async (delivered: { readonly id: string }) => {
      await uow
        .transaction('test consumer')
        .execute(
          sql`insert into contract_samples (id, name, counter, created_at) values (${randomUUID()}, ${delivered.id}, 0, now())`,
        );
    };
    const outcomes = await Promise.all([
      consumption.consume('test-feed', recorded.id, handle),
      consumption.consume('test-feed', recorded.id, handle),
      consumption.consume('test-feed', recorded.id, handle),
    ]);
    expect(outcomes.sort()).toEqual(['duplicate', 'duplicate', 'processed']);
    expect(await consumption.consume('test-feed', recorded.id, handle)).toBe('duplicate');

    const effects = await testDatabase.database.db.execute<{ count: number }>(
      sql`select count(*)::int as count from contract_samples where name = ${recorded.id}`,
    );
    expect(effects.rows[0]?.count).toBe(1);
  });
});
