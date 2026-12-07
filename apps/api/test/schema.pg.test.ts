import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../src/testing/postgres.js';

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
});
