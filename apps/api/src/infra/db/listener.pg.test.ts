import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { useTestDatabase } from '../../testing/postgres.js';
import { databaseUrl, dropDatabase, withClient } from '../../testing/postgres-admin.js';
import { PostgresListener } from './listener.js';

const testDatabase = useTestDatabase();

describe('PostgresListener', () => {
  const listeners: PostgresListener[] = [];
  afterEach(async () => {
    await Promise.all(listeners.splice(0).map((listener) => listener.stop()));
  });

  function listen(url = testDatabase.url) {
    const heard: string[] = [];
    const logger = new MemoryLogger();
    const applicationName = `listener-test-${randomUUID().slice(0, 8)}`;
    const listener = new PostgresListener({
      url,
      channel: 'test_channel',
      logger,
      onNotify: (payload) => heard.push(payload),
      reconnectDelayMs: 50,
      applicationName,
    });
    listeners.push(listener);
    return { listener, heard, logger, applicationName };
  }

  const notify = (payload: string) =>
    testDatabase.database.db.execute(sql`select pg_notify('test_channel', ${payload})`);

  it('hears notifications from committed transactions only', async () => {
    const { listener, heard } = listen();
    await listener.start();
    await listener.start();

    await notify('first');
    await expect(
      testDatabase.database.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_notify('test_channel', 'rolled back')`);
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    await testDatabase.database.db.execute(sql`select pg_notify('other_channel', 'elsewhere')`);
    await notify('second');

    await expect.poll(() => heard).toEqual(['first', 'second']);
  });

  it('reconnects after its connection is killed', async () => {
    const { listener, heard, logger, applicationName } = listen();
    await listener.start();
    await testDatabase.database.db.execute(
      sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = ${applicationName}`,
    );
    await expect.poll(() => logger.find('database listener reconnected')).toBeDefined();
    expect(logger.find('database listener failed')?.fields.channel).toBe('test_channel');

    await notify('after');
    await expect.poll(() => heard).toEqual(['after']);
  });

  it('keeps trying while the database refuses it, and stops trying when stopped', async () => {
    const { adminUrl } = inject('postgres');
    const name = `troupe_test_listener_${randomUUID().replaceAll('-', '')}`;
    await withClient(adminUrl, (client) => client.query(`create database ${name}`));
    const { listener, logger } = listen(databaseUrl(adminUrl, name));
    try {
      await listener.start();
      await dropDatabase(adminUrl, name);
      await expect
        .poll(
          () =>
            logger.entries.filter((e) => e.message === 'database listener could not reconnect')
              .length,
        )
        .toBeGreaterThanOrEqual(2);
      await listener.stop();
      const attempts = logger.entries.length;
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(logger.entries.length).toBe(attempts);
      expect(logger.find('database listener reconnected')).toBeUndefined();
    } finally {
      await dropDatabase(adminUrl, name);
    }
  });

  it('rejects a start it cannot connect for, and can stop afterwards', async () => {
    const unreachable = new URL(testDatabase.url);
    unreachable.port = '1';
    const { listener } = listen(unreachable.toString());
    await expect(listener.start()).rejects.toThrow();
    await listener.stop();
  });
});
