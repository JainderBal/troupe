import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../src/testing/postgres.js';
import { cascadesWithoutIndex } from './support/schema.js';

// Cloned from the template, which holds every migration.
const testDatabase = useTestDatabase();

describe('the schema', () => {
  it('declares no index descending: newest-first lists read ascending ones backwards', async () => {
    // Drizzle writes `.desc()` as DESC NULLS LAST, which `order by … desc` (nulls first) never
    // reads in order: Postgres would sort every page instead (§23's Paging).
    const result = await testDatabase.database.db.execute<{ name: string }>(sql`
      select indexname as name from pg_indexes
      where schemaname = 'public' and indexdef like '% DESC%'
      order by 1`);
    expect(result.rows.map(({ name }) => name)).toEqual([]);
  });

  it('deletes the children of every cascading foreign key through an index', async () => {
    const { rows } = await testDatabase.database.db.execute<{ name: string }>(
      sql`select tablename as name from pg_tables where schemaname = 'public'`,
    );
    const tables = rows.map(({ name }) => name);

    expect(tables).toContain('projects');
    expect(await cascadesWithoutIndex(testDatabase.database, tables)).toEqual([]);
  });

  it('notices a cascade with no index, or only a partial one', async () => {
    const { db } = testDatabase.database;
    // In a schema of its own, so the checks of every public table above never see it.
    await db.execute(sql`create schema probe`);
    await db.execute(sql`create table probe.parent (id uuid primary key)`);
    await db.execute(
      sql`create table probe.child (id uuid primary key,
            parent_id uuid not null references probe.parent on delete cascade)`,
    );
    const unindexed = () => cascadesWithoutIndex(testDatabase.database, ['probe.child']);

    expect(await unindexed()).toEqual(['probe.child.child_parent_id_fkey']);
    await db.execute(sql`create index on probe.child (parent_id) where id is not null`);
    expect(await unindexed()).toEqual(['probe.child.child_parent_id_fkey']);
    await db.execute(sql`create index on probe.child (parent_id)`);
    expect(await unindexed()).toEqual([]);
  });
});
