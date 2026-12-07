import { Validation } from './errors.js';

/** One page of results. `nextCursor` is null on the last page. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface PageRequest {
  readonly limit: number;
  /** The decoded position after which the page starts, or null for the first page. */
  readonly after: readonly CursorValue[] | null;
}

export type CursorValue = string | number;

export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 100;

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_PAGE_LIMIT;
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(limit)));
}

/** Cursors are opaque to clients: base64url JSON of the sort key values of the last item. */
export function encodeCursor(values: readonly CursorValue[]): string {
  return Buffer.from(JSON.stringify(values), 'utf8').toString('base64url');
}

/** The error for a cursor that no page handed out. */
export function invalidCursor(): Validation {
  return new Validation('invalid_cursor', 'The cursor is not valid.', [
    { path: 'cursor', message: 'Use the nextCursor value from a previous page.' },
  ]);
}

export function decodeCursor(cursor: string): CursorValue[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((value) => typeof value === 'string' || typeof value === 'number')
  ) {
    throw invalidCursor();
  }
  return parsed;
}

export function pageRequest(input: { limit?: number; cursor?: string | null }): PageRequest {
  return {
    limit: clampLimit(input.limit),
    after: input.cursor ? decodeCursor(input.cursor) : null,
  };
}

/**
 * Builds a page from `limit + 1` fetched rows: the extra row only signals that another page
 * exists. `cursorOf` returns the sort key values of an item.
 */
export function toPage<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (item: T) => readonly CursorValue[],
): Page<T> {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last !== undefined ? encodeCursor(cursorOf(last)) : null,
  };
}
