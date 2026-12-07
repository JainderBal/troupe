import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import {
  clampLimit,
  decodeCursor,
  DEFAULT_PAGE_LIMIT,
  encodeCursor,
  MAX_PAGE_LIMIT,
  pageRequest,
  toPage,
} from './pagination.js';

describe('page limits', () => {
  it('defaults, clamps and truncates', () => {
    expect(clampLimit(undefined)).toBe(DEFAULT_PAGE_LIMIT);
    expect(clampLimit(Number.NaN)).toBe(DEFAULT_PAGE_LIMIT);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(-5)).toBe(1);
    expect(clampLimit(10.9)).toBe(10);
    expect(clampLimit(10_000)).toBe(MAX_PAGE_LIMIT);
  });
});

describe('cursors', () => {
  it('round-trip sort key values', () => {
    const cursor = encodeCursor(['2026-01-01T00:00:00.000Z', 'abc', 3]);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toEqual(['2026-01-01T00:00:00.000Z', 'abc', 3]);
  });

  it.each([
    ['not base64 json', 'not a cursor!!'],
    ['an object', Buffer.from('{"a":1}').toString('base64url')],
    ['an empty array', Buffer.from('[]').toString('base64url')],
    ['nested values', Buffer.from('[[1]]').toString('base64url')],
  ])('reject %s', (_name, cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(Validation);
  });

  it('builds page requests', () => {
    expect(pageRequest({})).toEqual({ limit: DEFAULT_PAGE_LIMIT, after: null });
    expect(pageRequest({ limit: 5, cursor: encodeCursor(['x']) })).toEqual({
      limit: 5,
      after: ['x'],
    });
    expect(pageRequest({ cursor: null }).after).toBeNull();
  });
});

describe('toPage', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('returns a next cursor only when an extra row was fetched', () => {
    const page = toPage(rows, 2, (row) => [row.id]);
    expect(page.items).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(page.nextCursor).not.toBeNull();
    expect(decodeCursor(page.nextCursor!)).toEqual(['b']);

    const last = toPage(rows, 3, (row) => [row.id]);
    expect(last.items).toHaveLength(3);
    expect(last.nextCursor).toBeNull();
    expect(toPage([], 3, () => ['x']).nextCursor).toBeNull();
  });
});
