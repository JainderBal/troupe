import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate } from './allocation.js';
import { Validation } from './errors.js';
import { MAX_ABS_CENTS } from './money.js';
import { Split, TOTAL_BPS } from './split.js';

const amounts = (split: Split, amount: number) => allocate(amount, split).map((s) => s.amountCents);

/** Arbitrary valid split: 1–8 shares (some possibly 0 bps) adding up to exactly 10,000. */
const splitArb = fc
  .array(fc.nat({ max: 10_000 }), { minLength: 1, maxLength: 8 })
  .map((weights) => {
    const total = weights.reduce((a, b) => a + b, 0);
    if (total === 0) return Split.whole('m0');
    const bps = weights.map((w) => Math.floor((w * TOTAL_BPS) / total));
    const missing = TOTAL_BPS - bps.reduce((a, b) => a + b, 0);
    const largest = bps.indexOf(Math.max(...bps));
    bps[largest] = bps[largest]! + missing;
    return Split.of(bps.map((value, index) => ({ key: `m${index}`, bps: value })));
  });

const amountArb = fc.integer({ min: -MAX_ABS_CENTS, max: MAX_ABS_CENTS });

describe('allocate (examples)', () => {
  const thirds = Split.of([
    { key: 'a', bps: 3334 },
    { key: 'b', bps: 3333 },
    { key: 'c', bps: 3333 },
  ]);

  it('splits evenly when it can', () => {
    expect(
      amounts(
        Split.of([
          { key: 'a', bps: 5000 },
          { key: 'b', bps: 5000 },
        ]),
        1000,
      ),
    ).toEqual([500, 500]);
  });

  it('gives leftover cents to the largest remainders', () => {
    // exact portions: 33.34, 33.33, 33.33 → floors 33/33/33, one cent left for the .34
    expect(amounts(thirds, 100)).toEqual([34, 33, 33]);
    // 0.3334 / 0.3333 / 0.3333 → one cent goes to the largest remainder (a)
    expect(amounts(thirds, 1)).toEqual([1, 0, 0]);
  });

  it('breaks equal remainders by split order', () => {
    const halves = Split.of([
      { key: 'x', bps: 5000 },
      { key: 'y', bps: 5000 },
    ]);
    expect(amounts(halves, 1)).toEqual([1, 0]);
    const reversed = Split.of([
      { key: 'y', bps: 5000 },
      { key: 'x', bps: 5000 },
    ]);
    expect(allocate(1, reversed)).toEqual([
      { key: 'y', bps: 5000, amountCents: 1 },
      { key: 'x', bps: 5000, amountCents: 0 },
    ]);
  });

  it('never gives anything to a 0 bps share', () => {
    const split = Split.of([
      { key: 'a', bps: 0 },
      { key: 'b', bps: 7000 },
      { key: 'c', bps: 3000 },
    ]);
    expect(amounts(split, 1)).toEqual([0, 1, 0]);
    expect(amounts(split, 999)).toEqual([0, 699, 300]);
  });

  it('mirrors positive allocations for refunds', () => {
    expect(amounts(thirds, -100)).toEqual([-34, -33, -33]);
    expect(amounts(thirds, 0)).toEqual([0, 0, 0]);
    expect(amounts(thirds, -1).every((v) => !Object.is(v, -0))).toBe(true);
  });

  it('rejects fractional or out-of-range amounts', () => {
    expect(() => allocate(1.5, thirds)).toThrow(Validation);
    expect(() => allocate(MAX_ABS_CENTS + 1, thirds)).toThrow(Validation);
  });
});

describe('allocate (properties)', () => {
  it('always adds up to exactly the amount', () => {
    fc.assert(
      fc.property(amountArb, splitArb, (amount, split) => {
        const total = allocate(amount, split).reduce((sum, s) => sum + s.amountCents, 0);
        expect(total).toBe(amount);
      }),
    );
  });

  it('keeps one entry per share, in split order', () => {
    fc.assert(
      fc.property(amountArb, splitArb, (amount, split) => {
        expect(allocate(amount, split).map((s) => s.key)).toEqual(split.keys);
      }),
    );
  });

  it('never allocates a negative share of a positive amount', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MAX_ABS_CENTS }), splitArb, (amount, split) => {
        expect(allocate(amount, split).every((s) => s.amountCents >= 0)).toBe(true);
      }),
    );
  });

  it('stays within one cent of every exact portion', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), splitArb, (amount, split) => {
        for (const share of allocate(amount, split)) {
          const exact = (amount * share.bps) / TOTAL_BPS;
          expect(Math.abs(share.amountCents - exact)).toBeLessThan(1);
        }
      }),
    );
  });

  it('gives 0 bps shares nothing', () => {
    fc.assert(
      fc.property(amountArb, splitArb, (amount, split) => {
        for (const share of allocate(amount, split)) {
          if (share.bps === 0) expect(share.amountCents).toBe(0);
        }
      }),
    );
  });

  it('is deterministic and refunds mirror sales cent for cent', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MAX_ABS_CENTS }), splitArb, (amount, split) => {
        expect(allocate(amount, split)).toEqual(allocate(amount, split));
        const sale = allocate(amount, split);
        const refund = allocate(-amount, split);
        sale.forEach((share, i) => expect(share.amountCents + refund[i]!.amountCents).toBe(0));
      }),
    );
  });
});
