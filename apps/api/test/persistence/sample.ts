import { eq } from 'drizzle-orm';
import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { Conflict, NotFound } from '../../src/domain/errors.js';
import { versionColumn } from '../../src/infra/db/columns.js';
import { SQLSTATE, sqlStateOf } from '../../src/infra/db/errors.js';
import type { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import type { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTable } from '../../src/repositories/memory/table.js';
import type { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';

/**
 * A sample repository that exists only to prove the persistence foundation: the same contract
 * suite runs against its memory and Postgres versions. Real repositories follow this shape.
 */
export interface Sample {
  readonly id: string;
  readonly name: string;
  readonly counter: number;
  /** Optimistic-concurrency version, for the stale-edit contract test. */
  readonly version: number;
  readonly createdAt: Date;
}

export interface SampleRepository {
  /** @throws Conflict when the id exists. */
  insert(sample: Sample): Promise<void>;
  get(id: string): Promise<Sample | null>;
  /** Loads and locks the row until the unit ends. Only inside `uow.run`. */
  getForUpdate(id: string): Promise<Sample | null>;
  /** @throws NotFound when there is no such sample. */
  update(sample: Sample): Promise<void>;
  /** Oldest first (ids are UUIDv7). */
  list(): Promise<Sample[]>;
}

/** Test-only table, created in the template database next to the real migrations. */
export const TEST_FIXTURE_SQL = `
  create table contract_samples (
    id uuid primary key,
    name text not null,
    counter integer not null,
    version integer not null default 1,
    created_at timestamptz not null
  );
`;

const contractSamples = pgTable('contract_samples', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  counter: integer().notNull(),
  version: versionColumn(),
  createdAt: timestamp({ withTimezone: true }).notNull(),
});

function exists(id: string): Conflict {
  return new Conflict('sample_exists', `Sample ${id} already exists.`);
}

function missing(id: string): NotFound {
  return new NotFound('sample_not_found', `Sample ${id} not found.`);
}

export class MemorySampleRepository implements SampleRepository {
  readonly #table: MemoryTable<Sample>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#table = new MemoryTable(store, 'contract_samples');
    this.#uow = uow;
  }

  insert(sample: Sample): Promise<void> {
    if (this.#table.get(sample.id)) return Promise.reject(exists(sample.id));
    this.#table.insert(sample);
    return Promise.resolve();
  }

  get(id: string): Promise<Sample | null> {
    return Promise.resolve(this.#table.get(id));
  }

  getForUpdate(id: string): Promise<Sample | null> {
    // Units run one at a time, so holding the unit is holding the lock.
    if (!this.#uow.isActive()) return Promise.reject(new UnitOfWorkRequiredError('getForUpdate'));
    return this.get(id);
  }

  update(sample: Sample): Promise<void> {
    return this.#table.update(sample) ? Promise.resolve() : Promise.reject(missing(sample.id));
  }

  list(): Promise<Sample[]> {
    return Promise.resolve(this.#table.all().sort((a, b) => a.id.localeCompare(b.id)));
  }
}

export class PostgresSampleRepository implements SampleRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(sample: Sample): Promise<void> {
    try {
      await this.#uow.executor().insert(contractSamples).values(sample);
    } catch (error) {
      if (sqlStateOf(error) === SQLSTATE.uniqueViolation) throw exists(sample.id);
      throw error;
    }
  }

  async get(id: string): Promise<Sample | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(contractSamples)
      .where(eq(contractSamples.id, id));
    return row ?? null;
  }

  async getForUpdate(id: string): Promise<Sample | null> {
    const [row] = await this.#uow
      .transaction('getForUpdate')
      .select()
      .from(contractSamples)
      .where(eq(contractSamples.id, id))
      .for('update');
    return row ?? null;
  }

  async update(sample: Sample): Promise<void> {
    const updated = await this.#uow
      .executor()
      .update(contractSamples)
      .set({ name: sample.name, counter: sample.counter, version: sample.version })
      .where(eq(contractSamples.id, sample.id))
      .returning({ id: contractSamples.id });
    if (updated.length === 0) throw missing(sample.id);
  }

  list(): Promise<Sample[]> {
    return this.#uow.executor().select().from(contractSamples).orderBy(contractSamples.id);
  }
}
