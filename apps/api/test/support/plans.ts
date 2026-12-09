import { vi } from 'vitest';
import type { PostgresDatabase } from '../../src/infra/db/database.js';

/** A node of a query plan, as `explain (format json)` writes it: the fields tests read. */
export interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Index Name'?: string;
  readonly 'Scan Direction'?: string;
  readonly Plans?: readonly PlanNode[];
}

/** What node-postgres is called with: the statement's text, or a config holding it. */
type Sent = [statement: string | { readonly text: string }, values?: unknown[]];

/**
 * The plan Postgres picks for the one statement that `run` sends through `database`'s pool: every
 * node of it, outermost first. The statement runs as it is, then is explained with the same
 * values, so the plan is the real query's, not a copy of it.
 */
export async function planOf(
  database: PostgresDatabase,
  run: () => Promise<unknown>,
): Promise<PlanNode[]> {
  const pool = database.db.$client;
  const query = vi.spyOn(pool, 'query');
  let sent: Sent[];
  try {
    await run();
  } finally {
    sent = query.mock.calls.slice() as unknown as Sent[];
    query.mockRestore();
  }
  const [only, ...others] = sent;
  if (!only || others.length > 0) {
    throw new Error(`planOf: expected one statement, but ${sent.length} were sent`);
  }
  const [statement, values] = only;
  const text = typeof statement === 'string' ? statement : statement.text;
  const { rows } = await pool.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
    `explain (format json) ${text}`,
    values,
  );
  const nodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodes)];
  return nodes(rows[0]!['QUERY PLAN'][0].Plan);
}
