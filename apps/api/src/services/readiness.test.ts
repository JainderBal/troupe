import { describe, expect, it } from 'vitest';
import type { HealthCheck } from '../ports/health.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { ReadinessService } from './readiness.js';

function check(name: string, run: HealthCheck['check']): HealthCheck {
  return { name, check: run };
}

const ok = (name: string) => check(name, () => Promise.resolve());

describe('ReadinessService', () => {
  it('is ready with no checks', async () => {
    const readiness = new ReadinessService([], new MemoryLogger());
    expect(await readiness.report()).toEqual({ status: 'ready', checks: [] });
    expect(readiness.shuttingDown).toBe(false);
  });

  it('is ready when every check passes', async () => {
    const readiness = new ReadinessService([ok('database'), ok('queue')], new MemoryLogger());
    expect(await readiness.report()).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'queue', status: 'ok' },
      ],
    });
  });

  it('is not ready when a check fails, and logs the reason without exposing it', async () => {
    const logger = new MemoryLogger();
    const readiness = new ReadinessService(
      [
        ok('database'),
        check('queue', () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5'))),
      ],
      logger,
    );
    const report = await readiness.report();
    expect(report).toEqual({
      status: 'not_ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'queue', status: 'failing' },
      ],
    });
    expect(JSON.stringify(report)).not.toContain('10.0.0.5');
    expect(logger.find('readiness check failed')?.fields).toEqual({
      check: 'queue',
      err: 'connect ECONNREFUSED 10.0.0.5',
    });
  });

  it('treats a non-Error rejection as a failure', async () => {
    const logger = new MemoryLogger();
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const readiness = new ReadinessService([check('odd', () => Promise.reject('nope'))], logger);
    expect((await readiness.report()).status).toBe('not_ready');
    expect(logger.find('readiness check failed')?.fields).toEqual({ check: 'odd', err: 'nope' });
  });

  it('fails a check that takes too long and aborts it', async () => {
    let aborted = false;
    const hanging = check(
      'slow',
      (signal) =>
        new Promise<void>(() => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
        }),
    );
    const logger = new MemoryLogger();
    const readiness = new ReadinessService([hanging], logger, 20);
    expect(await readiness.report()).toEqual({
      status: 'not_ready',
      checks: [{ name: 'slow', status: 'failing' }],
    });
    expect(aborted).toBe(true);
    expect(logger.find('readiness check failed')?.fields).toEqual({
      check: 'slow',
      err: 'timed out after 20 ms',
    });
  });

  it('reports shutting_down without running checks once shutdown starts', async () => {
    let runs = 0;
    const counted = check('database', () => {
      runs += 1;
      return Promise.resolve();
    });
    const readiness = new ReadinessService([counted], new MemoryLogger());
    readiness.markShuttingDown();
    expect(await readiness.report()).toEqual({ status: 'shutting_down', checks: [] });
    expect(readiness.shuttingDown).toBe(true);
    expect(runs).toBe(0);
  });
});
