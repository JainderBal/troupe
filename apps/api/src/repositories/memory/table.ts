import { Conflict } from '../../domain/errors.js';
import type { MemoryStore } from './store.js';

/**
 * One table in a `MemoryStore`, with copy-in, copy-out semantics like a real database: callers
 * never hold a reference to a stored row, so changing a loaded object changes nothing until it is
 * saved.
 */
export class MemoryTable<T extends { readonly id: string }> {
  readonly #store: MemoryStore;
  readonly #name: string;

  constructor(store: MemoryStore, name: string) {
    this.#store = store;
    this.#name = name;
  }

  #rows(): Map<string, T> {
    return this.#store.table<T>(this.#name);
  }

  get(id: string): T | null {
    const row = this.#rows().get(id);
    return row === undefined ? null : structuredClone(row);
  }

  /** @throws Conflict when a row with the same id exists, like a primary key violation. */
  insert(row: T): void {
    const rows = this.#rows();
    if (rows.has(row.id)) {
      throw new Conflict(`${this.#name}_exists`, `A row with id ${row.id} already exists.`);
    }
    rows.set(row.id, structuredClone(row));
  }

  /** Replaces an existing row. Returns false when there is none. */
  update(row: T): boolean {
    const rows = this.#rows();
    if (!rows.has(row.id)) return false;
    rows.set(row.id, structuredClone(row));
    return true;
  }

  /** Removes a row. Returns false when there is none. */
  delete(id: string): boolean {
    return this.#rows().delete(id);
  }

  /** Every row, in insertion order. */
  all(): T[] {
    return [...this.#rows().values()].map((row) => structuredClone(row));
  }
}
