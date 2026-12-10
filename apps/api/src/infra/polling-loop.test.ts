import { afterEach, describe, expect, it } from 'vitest';
import { RecordingErrorReporter } from '../testing/error-reporter.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { PollingLoop } from './polling-loop.js';

describe('PollingLoop', () => {
  const loops: PollingLoop[] = [];
  afterEach(async () => {
    await Promise.all(loops.splice(0).map((loop) => loop.stop()));
  });

  function loop(
    run: () => Promise<number>,
    options: { idleMs?: number; failureBackoffMs?: number } = {},
  ) {
    const logger = new MemoryLogger();
    const errors = new RecordingErrorReporter();
    const created = new PollingLoop({
      name: 'test loop',
      run,
      idleMs: options.idleMs ?? 60_000,
      failureBackoffMs: options.failureBackoffMs ?? 60_000,
      logger,
      errors,
    });
    loops.push(created);
    return { loop: created, logger, errors };
  }

  it('keeps going while there is work, then waits until woken', async () => {
    const work = [3, 2, 0, 1, 0];
    let rounds = 0;
    const { loop: polling } = loop(() => {
      rounds += 1;
      return Promise.resolve(work.shift() ?? 0);
    });
    polling.start();
    polling.start();
    await expect.poll(() => rounds).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(rounds).toBe(3);

    polling.wake();
    await expect.poll(() => rounds).toBe(5);
  });

  it('polls again after the idle time without being woken', async () => {
    let rounds = 0;
    const { loop: polling } = loop(
      () => {
        rounds += 1;
        return Promise.resolve(0);
      },
      { idleMs: 10 },
    );
    polling.start();
    await expect.poll(() => rounds).toBeGreaterThanOrEqual(3);
  });

  it('runs another round when woken during one', async () => {
    let rounds = 0;
    let release!: () => void;
    const { loop: polling } = loop(() => {
      rounds += 1;
      if (rounds > 1) return Promise.resolve(0);
      return new Promise<number>((resolve) => {
        release = () => resolve(0);
      });
    });
    polling.start();
    await expect.poll(() => rounds).toBe(1);
    polling.wake();
    release();
    await expect.poll(() => rounds).toBe(2);
  });

  it('logs a failed round and backs off, even when woken', async () => {
    let rounds = 0;
    const { loop: polling, logger } = loop(
      () => {
        rounds += 1;
        return rounds === 1 ? Promise.reject(new Error('database down')) : Promise.resolve(0);
      },
      { failureBackoffMs: 50 },
    );
    polling.start();
    await expect.poll(() => rounds).toBe(1);
    polling.wake();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rounds).toBe(1);
    await expect.poll(() => rounds).toBe(2);
    expect(logger.find('polling loop round failed')?.fields).toEqual({
      loop: 'test loop',
      err: 'database down',
    });
  });

  it('reports the first failed round of each outage, not every round (#59)', async () => {
    const outcomes = ['down', 'down', 'ok', 'down'];
    let rounds = 0;
    const { loop: polling, errors } = loop(
      () => {
        rounds += 1;
        return outcomes[rounds - 1] === 'down'
          ? Promise.reject(new Error(`outage at round ${rounds}`))
          : Promise.resolve(0);
      },
      { idleMs: 1, failureBackoffMs: 1 },
    );
    polling.start();
    await expect.poll(() => rounds).toBeGreaterThanOrEqual(4);

    expect(errors.reports.map(({ error, context }) => [(error as Error).message, context])).toEqual(
      [
        ['outage at round 1', { source: 'loop', where: 'test loop' }],
        ['outage at round 4', { source: 'loop', where: 'test loop' }],
      ],
    );
  });

  it('logs a non-Error failure as text', async () => {
    let rounds = 0;
    const { loop: polling, logger } = loop(() => {
      rounds += 1;
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return rounds === 1 ? Promise.reject('plain string') : Promise.resolve(0);
    });
    polling.start();
    await expect
      .poll(() => logger.find('polling loop round failed')?.fields.err)
      .toBe('plain string');
  });

  it('stops promptly while waiting, and waits for a round in progress', async () => {
    let finished = false;
    let rounds = 0;
    const { loop: polling } = loop(async () => {
      rounds += 1;
      if (rounds === 2) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        finished = true;
      }
      return 0;
    });
    polling.start();
    await expect.poll(() => rounds).toBe(1);
    const started = Date.now();
    await polling.stop();
    expect(Date.now() - started).toBeLessThan(1_000);

    polling.start();
    await expect.poll(() => rounds).toBe(2);
    await polling.stop();
    expect(finished).toBe(true);
    await polling.stop();
  });
});
