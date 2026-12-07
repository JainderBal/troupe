import { describe, expect, it } from 'vitest';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { useTestDatabase } from '../../testing/postgres.js';
import { createPostgresDatabase } from './database.js';

const testDatabase = useTestDatabase();

describe('createPostgresDatabase', () => {
  it('passes its health check while the database answers', async () => {
    await expect(
      testDatabase.database.healthCheck.check(new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(testDatabase.database.healthCheck.name).toBe('database');
  });

  it('fails its health check once closed, and closes only once', async () => {
    const database = createPostgresDatabase({ url: testDatabase.url, logger: new MemoryLogger() });
    await database.healthCheck.check(new AbortController().signal);
    const closing = database.close();
    expect(database.close()).toBe(closing);
    await closing;
    await expect(database.healthCheck.check(new AbortController().signal)).rejects.toThrow();
  });

  it('fails its health check when the server is unreachable', async () => {
    const unreachable = new URL(testDatabase.url);
    unreachable.port = '1';
    const database = createPostgresDatabase({
      url: unreachable.toString(),
      logger: new MemoryLogger(),
    });
    await expect(database.healthCheck.check(new AbortController().signal)).rejects.toThrow();
    await database.close();
  });

  it('logs idle connection failures instead of crashing', async () => {
    const logger = new MemoryLogger();
    const database = createPostgresDatabase({ url: testDatabase.url, logger });
    await database.healthCheck.check(new AbortController().signal);
    const pool = (
      database.db as unknown as { $client: { emit(event: string, error: Error): void } }
    ).$client;
    pool.emit('error', new Error('terminating connection due to administrator command'));
    expect(logger.find('idle database connection failed')?.fields).toEqual({
      err: 'terminating connection due to administrator command',
    });
    await database.close();
  });
});
