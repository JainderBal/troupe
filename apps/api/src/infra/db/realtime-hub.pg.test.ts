import { afterEach, describe, expect, it } from 'vitest';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { useTestDatabase } from '../../testing/postgres.js';
import { PostgresRealtimeHub } from './realtime-hub.js';

const testDatabase = useTestDatabase();

describe('PostgresRealtimeHub', () => {
  const hubs: PostgresRealtimeHub[] = [];
  afterEach(async () => {
    await Promise.all(hubs.splice(0).map((hub) => hub.stop()));
  });

  /** One instance's hub, and every stream it hears. */
  function instance() {
    const hub = new PostgresRealtimeHub({
      db: testDatabase.database.db,
      listenUrl: testDatabase.url,
      logger: new MemoryLogger(),
      reconnectDelayMs: 50,
    });
    hubs.push(hub);
    const heard: string[] = [];
    hub.subscribe((streams) => heard.push(...streams));
    return { hub, heard };
  }

  it('reaches every instance that listens, the publisher too, but not one that only publishes', async () => {
    const [api1, api2, worker] = [instance(), instance(), instance()];
    await api1.hub.start();
    await api2.hub.start();

    await worker.hub.publish(['project:a', 'user:b']);
    await api1.hub.publish(['project:c']);

    await expect.poll(() => api2.heard).toEqual(['project:a', 'user:b', 'project:c']);
    await expect.poll(() => api1.heard).toEqual(['project:a', 'user:b', 'project:c']);
    expect(worker.heard).toEqual([]);
  });

  it('carries more streams than one notification holds', async () => {
    const api = instance();
    await api.hub.start();
    const streams = Array.from(
      { length: 400 },
      (_, index) => `project:${String(index).padStart(36, '0')}`,
    );

    await api.hub.publish(streams);
    await expect.poll(() => api.heard.length).toBe(400);
    expect(api.heard).toEqual(streams);
  });

  it('stops hearing once stopped', async () => {
    const [api, worker] = [instance(), instance()];
    await api.hub.start();
    await api.hub.stop();
    await api.hub.start();
    await api.hub.stop();

    await worker.hub.publish(['project:a']);
    // A listener still running would hear this second hint after the first.
    const probe = instance();
    await probe.hub.start();
    await worker.hub.publish(['project:b']);
    await expect.poll(() => probe.heard).toEqual(['project:b']);
    expect(api.heard).toEqual([]);
  });
});
