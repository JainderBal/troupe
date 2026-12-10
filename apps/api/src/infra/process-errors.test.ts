import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { RecordingErrorReporter } from '../testing/error-reporter.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { reportCrashes } from './process-errors.js';

/** Stands in for `process`: emits its crash events and records how it exits. */
class FakeProcess extends EventEmitter {
  readonly exits: number[] = [];

  exit(code: number): void {
    this.exits.push(code);
  }
}

describe('reportCrashes', () => {
  it('logs an error nothing caught, reports it once, then exits 1', async () => {
    const target = new FakeProcess();
    const logger = new MemoryLogger();
    const errors = new RecordingErrorReporter();
    reportCrashes({ logger, errors }, target);

    target.emit('uncaughtException', new Error('boom'));
    target.emit('unhandledRejection', 'and a rejection while crashing');
    await new Promise((resolve) => setImmediate(resolve));

    expect(logger.entries.filter((entry) => entry.message === 'uncaught error')).toHaveLength(2);
    expect(errors.reports).toEqual([
      { error: new Error('boom'), context: { source: 'process', where: 'uncaughtException' } },
    ]);
    expect(errors.flushes).toBe(1);
    expect(target.exits).toEqual([1]);
  });

  it('reports a rejection nothing handled', async () => {
    const target = new FakeProcess();
    const errors = new RecordingErrorReporter();
    reportCrashes({ logger: new MemoryLogger(), errors }, target);

    target.emit('unhandledRejection', 'a string');
    await new Promise((resolve) => setImmediate(resolve));

    expect(errors.reports).toEqual([
      { error: 'a string', context: { source: 'process', where: 'unhandledRejection' } },
    ]);
    expect(target.exits).toEqual([1]);
  });
});
