import { describe, expect, it } from 'vitest';
import { logLines, startWorker } from './support/main-process.js';

describe('worker', () => {
  it('exits 0 at once with memory data, since the API runs jobs itself', async () => {
    const run = startWorker({ NODE_ENV: 'test', LOG_LEVEL: 'info' });
    const [code] = await run.closed;
    expect(code).toBe(0);
    expect(logLines(run.output().stdout).map((entry) => entry.msg)).toContain(
      'worker not needed: with memory data the API runs jobs itself',
    );
  }, 30_000);

  it('refuses to start with bad configuration', async () => {
    const run = startWorker({ NODE_ENV: 'test', DATA_DRIVER: 'postgres' });
    const [code] = await run.closed;
    expect(code).toBe(1);
    expect(run.output().stderr).toContain('  - DATABASE_URL: ');
  }, 30_000);
});
