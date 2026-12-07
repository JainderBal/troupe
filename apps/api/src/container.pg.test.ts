import { describe, expect, it } from 'vitest';
import { createContainer } from './container.js';
import { testConfig } from './testing/config.js';
import { MemoryLogger } from './testing/memory-logger.js';
import { useTestDatabase } from './testing/postgres.js';

const testDatabase = useTestDatabase();

describe('createContainer with Postgres', () => {
  it('registers a database readiness check and closes the pool', async () => {
    const container = createContainer(testConfig({ DATABASE_URL: testDatabase.url }), {
      logger: new MemoryLogger(),
    });
    const ready = await container.app.request('/readyz');
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      status: 'ready',
      checks: [{ name: 'database', status: 'ok' }],
    });

    expect(
      await container.unitOfWork.run(() => Promise.resolve(container.unitOfWork.isActive())),
    ).toBe(true);

    await container.close();
    const closed = await container.app.request('/readyz');
    expect(closed.status).toBe(503);
    expect(await closed.json()).toEqual({
      status: 'not_ready',
      checks: [{ name: 'database', status: 'failing' }],
    });
  });
});
