export type MemorySnapshot = ReadonlyMap<string, ReadonlyMap<string, unknown>>;

/**
 * The in-memory "database" behind the memory repositories of one container: named tables of
 * plain rows keyed by id. Rows must be structured-cloneable data (strings, numbers, booleans,
 * dates, arrays, plain objects), exactly what a Postgres row would hold.
 */
export class MemoryStore {
  readonly #tables = new Map<string, Map<string, unknown>>();

  /** The live table. Repositories look it up on every call; never cache it across a unit. */
  table<T>(name: string): Map<string, T> {
    let rows = this.#tables.get(name);
    if (!rows) {
      rows = new Map();
      this.#tables.set(name, rows);
    }
    return rows as Map<string, T>;
  }

  /** A deep copy of every table, taken when a unit of work starts. */
  snapshot(): MemorySnapshot {
    return new Map([...this.#tables].map(([name, rows]) => [name, structuredClone(rows)]));
  }

  /** Puts every table back as it was in `snapshot`, keeping the same Map objects. */
  restore(snapshot: MemorySnapshot): void {
    for (const [name, rows] of this.#tables) {
      rows.clear();
      for (const [id, row] of snapshot.get(name) ?? []) rows.set(id, row);
    }
  }
}
