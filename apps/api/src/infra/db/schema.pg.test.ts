import { is, sql } from 'drizzle-orm';
import { toSnakeCase } from 'drizzle-orm/casing';
import { getTableConfig, type PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../testing/postgres.js';
import * as schema from './schema/index.js';

// Cloned from the template, which holds every migration.
const testDatabase = useTestDatabase();

/** Made in the template next to the migrations, for the persistence contract (sample.ts). */
const TEST_ONLY_TABLES = new Set(['contract_samples']);

/** Postgres's one-letter delete rules (`pg_constraint.confdeltype`), spelled as Drizzle does. */
const DELETE_RULES: Readonly<Record<string, string>> = {
  a: 'no action',
  r: 'restrict',
  c: 'cascade',
  n: 'set null',
  d: 'set default',
};

interface ForeignKey {
  readonly table: string;
  readonly columns: readonly string[];
  readonly references: string;
  readonly foreignColumns: readonly string[];
  readonly onDelete: string;
}

const tables = Object.values(schema as Record<string, unknown>).filter((value): value is PgTable =>
  is(value, PgTable),
);

/** A column's name in the database: the schema names columns by key, in snake case. */
function columnName(column: PgColumn): string {
  return column.keyAsName ? toSnakeCase(column.name) : column.name;
}

const keyOf = ({ table, columns }: ForeignKey) => `${table}(${columns.join(',')})`;
const byKey = (a: ForeignKey, b: ForeignKey) => keyOf(a).localeCompare(keyOf(b));

/**
 * The schema and the migrations are written separately (`drizzle-kit generate` writes the second
 * from the first), so a schema change committed without its migration would only show up at run
 * time. These compare the two.
 */
describe('the Drizzle schema against the migrated database', () => {
  it('has the same tables', async () => {
    const { rows } = await testDatabase.database.db.execute<{ name: string }>(
      sql`select tablename as name from pg_tables where schemaname = 'public'`,
    );

    expect(
      rows
        .map(({ name }) => name)
        .filter((name) => !TEST_ONLY_TABLES.has(name))
        .sort(),
    ).toEqual(tables.map((table) => getTableConfig(table).name).sort());
  });

  it('has the same foreign keys, with the same delete rules', async () => {
    const { rows } = await testDatabase.database.db.execute<{
      table: string;
      columns: string[];
      references: string;
      foreignColumns: string[];
      rule: string;
    }>(
      sql`select c.conrelid::regclass::text as "table",
                 array(select a.attname::text
                       from unnest(c.conkey) with ordinality as k(attnum, n)
                       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
                       order by k.n) as columns,
                 c.confrelid::regclass::text as "references",
                 array(select a.attname::text
                       from unnest(c.confkey) with ordinality as k(attnum, n)
                       join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum
                       order by k.n) as "foreignColumns",
                 c.confdeltype as rule
          from pg_constraint c
          where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
    );
    const migrated: ForeignKey[] = rows.map(({ rule, ...row }) => ({
      ...row,
      onDelete: DELETE_RULES[rule] ?? rule,
    }));
    const declared: ForeignKey[] = tables.flatMap((table) => {
      const config = getTableConfig(table);
      return config.foreignKeys.map((foreignKey) => {
        const reference = foreignKey.reference();
        return {
          table: config.name,
          columns: reference.columns.map(columnName),
          references: getTableConfig(reference.foreignTable).name,
          foreignColumns: reference.foreignColumns.map(columnName),
          onDelete: foreignKey.onDelete ?? 'no action',
        };
      });
    });

    expect(migrated.length).toBeGreaterThan(0);
    expect(declared.sort(byKey)).toEqual(migrated.sort(byKey));
  });
});
