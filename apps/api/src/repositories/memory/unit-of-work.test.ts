import { describe, expect, it } from 'vitest';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { MemoryStore } from './store.js';
import { MemoryUnitOfWork } from './unit-of-work.js';

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('MemoryUnitOfWork', () => {
  it('runs units one at a time', async () => {
    const uow = new MemoryUnitOfWork(new MemoryStore(), new MemoryLogger());
    const events: string[] = [];
    const started = gate();
    const release = gate();

    const first = uow.run(async () => {
      events.push('first started');
      started.open();
      await release.opened;
      events.push('first finished');
    });
    const second = uow.run(() => {
      events.push('second started');
      return Promise.resolve();
    });

    await started.opened;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(['first started']);
    release.open();
    await Promise.all([first, second]);
    expect(events).toEqual(['first started', 'first finished', 'second started']);
  });

  it('lets a failed unit release the next one', async () => {
    const uow = new MemoryUnitOfWork(new MemoryStore(), new MemoryLogger());
    await expect(uow.run(() => Promise.reject(new Error('first fails')))).rejects.toThrow();
    expect(await uow.run(() => Promise.resolve('second runs'))).toBe('second runs');
  });

  it('joins the current unit from a nested run instead of waiting for it', async () => {
    const uow = new MemoryUnitOfWork(new MemoryStore(), new MemoryLogger());
    const result = await uow.run(() => uow.run(() => Promise.resolve(uow.isActive())));
    expect(result).toBe(true);
    expect(uow.isActive()).toBe(false);
  });

  it('restores every table, including tables first used inside the unit', async () => {
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const projects = store.table<{ id: string; title: string }>('projects');
    projects.set('p1', { id: 'p1', title: 'Launch' });

    await expect(
      uow.run(() => {
        projects.set('p1', { id: 'p1', title: 'Changed' });
        projects.set('p2', { id: 'p2', title: 'Added' });
        store.table('tasks').set('t1', { id: 't1' });
        return Promise.reject(new Error('rule broken'));
      }),
    ).rejects.toThrow('rule broken');

    expect([...projects.values()]).toEqual([{ id: 'p1', title: 'Launch' }]);
    expect(store.table('tasks').size).toBe(0);
    expect(store.table('projects')).toBe(projects);
  });

  it('runs after-commit callbacks once the outermost unit commits, before the next unit', async () => {
    const uow = new MemoryUnitOfWork(new MemoryStore(), new MemoryLogger());
    const events: string[] = [];
    const first = uow.run(async () => {
      uow.afterCommit(() => events.push(`committed (inside a unit: ${uow.isActive()})`));
      await uow.run(() => {
        uow.afterCommit(() => events.push('nested work committed'));
        return Promise.resolve();
      });
      events.push('work done');
    });
    const second = uow.run(() => {
      events.push('next unit');
      return Promise.resolve();
    });
    await Promise.all([first, second]);
    expect(events).toEqual([
      'work done',
      'committed (inside a unit: false)',
      'nested work committed',
      'next unit',
    ]);
  });

  it('drops the callbacks of a unit that rolls back, and runs one at once outside a unit', async () => {
    const uow = new MemoryUnitOfWork(new MemoryStore(), new MemoryLogger());
    const called: string[] = [];
    await expect(
      uow.run(() => {
        uow.afterCommit(() => called.push('rolled back'));
        return Promise.reject(new Error('rule broken'));
      }),
    ).rejects.toThrow('rule broken');
    uow.afterCommit(() => called.push('outside'));
    expect(called).toEqual(['outside']);
  });

  it('logs a callback that throws, runs the rest and keeps the result', async () => {
    const logger = new MemoryLogger();
    const uow = new MemoryUnitOfWork(new MemoryStore(), logger);
    const called: string[] = [];
    const result = await uow.run(() => {
      uow.afterCommit(() => {
        throw new Error('callback broke');
      });
      uow.afterCommit(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'plain string';
      });
      uow.afterCommit(() => called.push('still runs'));
      return Promise.resolve('committed');
    });
    expect(result).toBe('committed');
    expect(called).toEqual(['still runs']);
    expect(
      logger.entries
        .filter((entry) => entry.message === 'after-commit callback failed')
        .map((entry) => [entry.level, entry.fields.err]),
    ).toEqual([
      ['error', 'callback broke'],
      ['error', 'plain string'],
    ]);
  });
});
