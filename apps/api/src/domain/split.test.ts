import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import { isBasisPoints, Split, TOTAL_BPS } from './split.js';

function fieldErrorsOf(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    if (error instanceof Validation) return error.fieldErrors.map((e) => e.path);
  }
  throw new Error('expected a Validation error');
}

describe('basis points', () => {
  it('are whole numbers from 0 to 10,000', () => {
    expect(TOTAL_BPS).toBe(10_000);
    expect(isBasisPoints(0)).toBe(true);
    expect(isBasisPoints(10_000)).toBe(true);
    expect(isBasisPoints(2500)).toBe(true);
    expect(isBasisPoints(-1)).toBe(false);
    expect(isBasisPoints(10_001)).toBe(false);
    expect(isBasisPoints(12.5)).toBe(false);
  });
});

describe('Split', () => {
  it('accepts shares that add up to 10,000 and keeps their order', () => {
    const split = Split.of([
      { key: 'b', bps: 6000 },
      { key: 'a', bps: 4000 },
      { key: 'c', bps: 0 },
    ]);
    expect(split.keys).toEqual(['b', 'a', 'c']);
    expect(split.bpsFor('a')).toBe(4000);
    expect(split.bpsFor('missing')).toBe(0);
    expect(split.includes('c')).toBe(true);
    expect(split.includes('d')).toBe(false);
  });

  it('copies the input so later mutation cannot change it', () => {
    const shares = [{ key: 'a', bps: 10_000 }];
    const split = Split.of(shares);
    shares[0]!.bps = 1;
    expect(split.bpsFor('a')).toBe(10_000);
  });

  it('builds a single-owner split', () => {
    expect(Split.whole('solo').shares).toEqual([{ key: 'solo', bps: 10_000 }]);
  });

  it('rejects an empty split', () => {
    expect(fieldErrorsOf(() => Split.of([]))).toEqual(['shares']);
  });

  it('rejects totals other than 10,000', () => {
    expect(() =>
      Split.of([
        { key: 'a', bps: 5000 },
        { key: 'b', bps: 4999 },
      ]),
    ).toThrow(/add up to 9999/);
  });

  it('reports every bad share by path', () => {
    expect(
      fieldErrorsOf(() =>
        Split.of([
          { key: 'a', bps: 5000 },
          { key: 'a', bps: 5000 },
          { key: '', bps: 0 },
          { key: 'c', bps: 12.5 },
          { key: 'd', bps: -1 },
        ]),
      ),
    ).toEqual(['shares.1.key', 'shares.2.key', 'shares.3.bps', 'shares.4.bps']);
  });
});
