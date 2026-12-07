import { sql } from 'drizzle-orm';
import type { PostgresDatabase } from '../../src/infra/db/database.js';

/**
 * The foreign keys from `tables` that cascade (on delete cascade, set null or set default) with no
 * unconditional index leading with one of their columns: deleting a parent row would scan the
 * whole child table for its children, once for each row deleted. Foreign keys to people need no
 * index, as people are anonymized, never deleted.
 */
export async function cascadesWithoutIndex(
  database: PostgresDatabase,
  tables: readonly string[],
): Promise<string[]> {
  const result = await database.db.execute<{ name: string }>(sql`
    select c.conrelid::regclass::text || '.' || c.conname as name
    from pg_constraint c
    where c.contype = 'f'
      and c.confdeltype in ('c', 'n', 'd')
      and c.conrelid::regclass::text = any(${`{${tables.join(',')}}`}::text[])
      and not exists (
        select 1 from pg_index i
        where i.indrelid = c.conrelid and i.indpred is null and i.indkey[0] = any(c.conkey))
    order by 1`);
  return result.rows.map((row) => row.name);
}
