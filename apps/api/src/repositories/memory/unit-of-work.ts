import { AsyncLocalStorage } from 'node:async_hooks';
import type { UnitOfWork, UnitOptions } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';

/**
 * The memory version of a unit of work. Units run one at a time, which makes every unit
 * serializable and every `getForUpdate` lock trivially held. Each unit snapshots the store first
 * and restores it if the work throws. A nested `run` joins the unit it is called from.
 */
export class MemoryUnitOfWork implements UnitOfWork {
  readonly #store: MemoryStore;
  readonly #context = new AsyncLocalStorage<true>();
  #tail: Promise<unknown> = Promise.resolve();

  constructor(store: MemoryStore) {
    this.#store = store;
  }

  isActive(): boolean {
    return this.#context.getStore() === true;
  }

  run<T>(work: () => Promise<T>, _options?: UnitOptions): Promise<T> {
    if (this.isActive()) return work();

    const result = this.#tail.then(() =>
      this.#context.run(true, async () => {
        const snapshot = this.#store.snapshot();
        try {
          return await work();
        } catch (error) {
          this.#store.restore(snapshot);
          throw error;
        }
      }),
    );
    // The next unit waits for this one to settle, whether it committed or rolled back.
    this.#tail = result.catch(() => undefined);
    return result;
  }
}
