import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from '../../ports/logger.js';
import { runAfterCommit, type UnitOfWork, type UnitOptions } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';

interface ActiveUnit {
  readonly committed: (() => void)[];
}

/**
 * The memory version of a unit of work. Units run one at a time, which makes every unit
 * serializable and every `getForUpdate` lock trivially held. Each unit snapshots the store first
 * and restores it if the work throws. A nested `run` joins the unit it is called from.
 */
export class MemoryUnitOfWork implements UnitOfWork {
  readonly #store: MemoryStore;
  readonly #logger: Logger;
  readonly #context = new AsyncLocalStorage<ActiveUnit>();
  #tail: Promise<unknown> = Promise.resolve();

  constructor(store: MemoryStore, logger: Logger) {
    this.#store = store;
    this.#logger = logger;
  }

  isActive(): boolean {
    return this.#context.getStore() !== undefined;
  }

  afterCommit(callback: () => void): void {
    const unit = this.#context.getStore();
    if (unit) unit.committed.push(callback);
    else runAfterCommit([callback], this.#logger);
  }

  run<T>(work: () => Promise<T>, _options?: UnitOptions): Promise<T> {
    if (this.isActive()) return work();

    const result = this.#tail
      .then(() => {
        const unit: ActiveUnit = { committed: [] };
        return this.#context.run(unit, async () => {
          const snapshot = this.#store.snapshot();
          try {
            return { value: await work(), unit };
          } catch (error) {
            this.#store.restore(snapshot);
            throw error;
          }
        });
      })
      // Attached outside the unit, so callbacks run outside it, and before the next unit starts.
      .then(({ value, unit }) => {
        runAfterCommit(unit.committed, this.#logger);
        return value;
      });
    // The next unit waits for this one to settle, whether it committed or rolled back.
    this.#tail = result.catch(() => undefined);
    return result;
  }
}
