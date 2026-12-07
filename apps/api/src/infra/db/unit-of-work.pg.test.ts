import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { UnitOfWorkRequiredError } from '../../repositories/unit-of-work.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { useTestDatabase } from '../../testing/postgres.js';
import { SQLSTATE } from './errors.js';
import { PostgresUnitOfWork, type PostgresUnitOfWorkOptions } from './unit-of-work.js';

const testDatabase = useTestDatabase();

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('PostgresUnitOfWork', () => {
  function setup(options: PostgresUnitOfWorkOptions = {}) {
    const logger = new MemoryLogger();
    const { db } = testDatabase.database;
    const uow = new PostgresUnitOfWork(db, logger, { sleep: () => Promise.resolve(), ...options });
    const counterOf = async (name: string) => {
      const result = await db.execute<{ counter: number }>(
        sql`select counter from contract_samples where name = ${name}`,
      );
      return result.rows[0]?.counter;
    };
    const insert = (name: string) =>
      db.execute(
        sql`insert into contract_samples (id, name, counter, created_at)
            values (gen_random_uuid(), ${name}, 0, now())`,
      );
    return { uow, logger, db, counterOf, insert };
  }

  it('queries through the pool outside a unit and through the transaction inside', async () => {
    const { uow } = setup();
    expect(uow.isActive()).toBe(false);
    expect(() => uow.transaction('lock')).toThrow(UnitOfWorkRequiredError);

    const backend = async () => {
      const result = await uow
        .executor()
        .execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      return result.rows[0]?.pid;
    };
    await uow.run(async () => {
      const first = await backend();
      expect(await backend()).toBe(first);
      expect(uow.transaction('lock')).toBe(uow.executor());
    });
  });

  it('uses read committed by default and the requested isolation level otherwise', async () => {
    const { uow } = setup();
    const level = async () => {
      const result = await uow
        .executor()
        .execute<{ level: string }>(sql`select current_setting('transaction_isolation') as level`);
      return result.rows[0]?.level;
    };
    expect(await uow.run(level)).toBe('read committed');
    expect(await uow.run(level, { isolation: 'serializable' })).toBe('serializable');
    expect(await uow.run(level, { isolation: 'repeatable read' })).toBe('repeatable read');
  });

  it('retries a serialization failure, then succeeds', async () => {
    const { uow, logger, counterOf, insert } = setup();
    await insert('serial');
    const firstRead = gate();
    const otherCommitted = gate();
    let attempts = 0;

    const increment = async (by: number) => {
      const result = await uow
        .executor()
        .execute<{ counter: number }>(
          sql`select counter from contract_samples where name = 'serial'`,
        );
      const counter = result.rows[0]?.counter ?? 0;
      return counter + by;
    };
    const write = (counter: number) =>
      uow
        .executor()
        .execute(sql`update contract_samples set counter = ${counter} where name = 'serial'`);

    const conflicting = uow.run(
      async () => {
        attempts += 1;
        const next = await increment(1);
        if (attempts === 1) {
          firstRead.open();
          await otherCommitted.opened;
        }
        await write(next);
      },
      { isolation: 'serializable' },
    );

    await firstRead.opened;
    // A separate unit (its own connection) changes the row and commits first.
    await uow.run(async () => write(await increment(10)), { isolation: 'serializable' });
    otherCommitted.open();
    await conflicting;

    expect(attempts).toBe(2);
    expect(await counterOf('serial')).toBe(11);
    expect(logger.find('unit of work conflicted; retrying')?.fields).toEqual({
      attempt: 1,
      code: SQLSTATE.serializationFailure,
    });
  });

  it('retries the victim of a deadlock, then both units succeed', async () => {
    const { uow, logger, counterOf, insert } = setup();
    await insert('left');
    await insert('right');
    const locked = { left: gate(), right: gate() };

    const transfer = (first: 'left' | 'right', second: 'left' | 'right') =>
      uow.run(async () => {
        const db = uow.transaction('transfer');
        await db.execute(sql`set local deadlock_timeout = '50ms'`);
        await db.execute(
          sql`update contract_samples set counter = counter + 1 where name = ${first}`,
        );
        locked[first].open();
        await locked[second].opened;
        await db.execute(
          sql`update contract_samples set counter = counter + 1 where name = ${second}`,
        );
      });

    await Promise.all([transfer('left', 'right'), transfer('right', 'left')]);

    expect(await counterOf('left')).toBe(2);
    expect(await counterOf('right')).toBe(2);
    expect(logger.find('unit of work conflicted; retrying')?.fields).toMatchObject({
      code: SQLSTATE.deadlockDetected,
    });
  });

  it('gives up after the configured number of attempts', async () => {
    const pauses: number[] = [];
    const { uow, logger } = setup({
      maxAttempts: 3,
      backoffMs: (attempt) => attempt * 100,
      sleep: (ms) => {
        pauses.push(ms);
        return Promise.resolve();
      },
    });
    let attempts = 0;
    const conflict = Object.assign(new Error('could not serialize access'), { code: '40001' });

    await expect(
      uow.run(() => {
        attempts += 1;
        return Promise.reject(conflict);
      }),
    ).rejects.toBe(conflict);
    expect(attempts).toBe(3);
    expect(pauses).toEqual([100, 200]);
    expect(logger.entries.filter((entry) => entry.message.includes('retrying'))).toHaveLength(2);
  });

  it('does not retry other errors', async () => {
    const { uow } = setup();
    let attempts = 0;
    await expect(
      uow.run(() => {
        attempts += 1;
        return Promise.reject(new Error('rule broken'));
      }),
    ).rejects.toThrow('rule broken');
    expect(attempts).toBe(1);

    const unique = Object.assign(new Error('duplicate key'), { code: SQLSTATE.uniqueViolation });
    await expect(uow.run(() => Promise.reject(unique))).rejects.toBe(unique);
  });

  it('uses the default backoff and sleep when none are given', async () => {
    const logger = new MemoryLogger();
    const uow = new PostgresUnitOfWork(testDatabase.database.db, logger, { maxAttempts: 2 });
    const conflict = Object.assign(new Error('deadlock'), { code: '40P01' });
    const started = Date.now();
    await expect(uow.run(() => Promise.reject(conflict))).rejects.toBe(conflict);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });

  it('runs after-commit callbacks once the transaction has committed', async () => {
    const { uow, counterOf } = setup();
    let visible: Promise<number | undefined> | undefined;
    let active: boolean | undefined;
    await uow.run(async () => {
      await uow.executor().execute(
        sql`insert into contract_samples (id, name, counter, created_at)
            values (gen_random_uuid(), 'after-commit', 7, now())`,
      );
      uow.afterCommit(() => {
        active = uow.isActive();
        // Another connection: it sees the row only if the commit already happened.
        visible = counterOf('after-commit');
      });
      expect(visible).toBeUndefined();
    });
    expect(active).toBe(false);
    expect(await visible).toBe(7);
  });

  it('drops the callbacks of a rolled-back unit and of a retried attempt', async () => {
    const { uow, logger } = setup();
    const called: string[] = [];
    await expect(
      uow.run(() => {
        uow.afterCommit(() => called.push('rolled back'));
        return Promise.reject(new Error('rule broken'));
      }),
    ).rejects.toThrow('rule broken');

    let attempts = 0;
    await uow.run(() => {
      attempts += 1;
      uow.afterCommit(() => called.push(`attempt ${attempts}`));
      if (attempts === 1) {
        return Promise.reject(Object.assign(new Error('conflict'), { code: '40001' }));
      }
      return Promise.resolve();
    });
    uow.afterCommit(() => called.push('outside a unit'));
    uow.afterCommit(() => {
      throw new Error('callback broke');
    });
    expect(called).toEqual(['attempt 2', 'outside a unit']);
    expect(logger.find('after-commit callback failed')?.fields).toEqual({ err: 'callback broke' });
  });

  it('exposes the unit connection for SQL that does not go through Drizzle', async () => {
    const { uow } = setup();
    expect(uow.currentClient()).toBeUndefined();
    await uow.run(async () => {
      const raw = await uow.currentClient()?.query('select pg_backend_pid() as pid');
      const drizzled = await uow
        .executor()
        .execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      expect(raw?.rows).toEqual(drizzled.rows);
    });
  });

  it('retries a unit whose commit fails to serialize', async () => {
    const { uow, logger } = setup();
    const firstWrote = gate();
    const secondWrote = gate();
    const firstCommitted = gate();
    // Each unit reads one group and inserts into the other: write skew, which serializable
    // isolation refuses at the second commit.
    const readThenInsert = async (read: string, insert: string) => {
      const db = uow.executor();
      await db.execute(sql`select count(*) from contract_samples where name like ${read}`);
      await db.execute(
        sql`insert into contract_samples (id, name, counter, created_at)
            values (gen_random_uuid(), ${insert}, 1, now())`,
      );
    };

    const first = uow.run(
      async () => {
        await readThenInsert('skew-a%', 'skew-b-1');
        firstWrote.open();
        await secondWrote.opened;
      },
      { isolation: 'serializable' },
    );
    let secondAttempts = 0;
    const second = uow.run(
      async () => {
        secondAttempts += 1;
        if (secondAttempts === 1) await firstWrote.opened;
        await readThenInsert('skew-b%', 'skew-a-1');
        if (secondAttempts === 1) {
          secondWrote.open();
          await firstCommitted.opened;
        }
      },
      { isolation: 'serializable' },
    );
    await first;
    firstCommitted.open();
    await second;

    expect(secondAttempts).toBe(2);
    expect(logger.find('unit of work conflicted; retrying')?.fields).toEqual({
      attempt: 1,
      code: SQLSTATE.serializationFailure,
    });
  });

  it('closes a connection that drops during a unit instead of reusing it', async () => {
    const { uow, db } = setup();
    const pid = async () => {
      const result = await uow
        .executor()
        .execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      return result.rows[0]?.pid;
    };
    let killed: number | undefined;
    await expect(
      uow.run(async () => {
        killed = await pid();
        await db.execute(sql`select pg_terminate_backend(${killed})`);
        await pid();
      }),
    ).rejects.toThrow();
    expect(killed).toEqual(expect.any(Number));
    expect(await uow.run(pid)).not.toBe(killed);
  });
});
