import { describe, expect, it } from 'vitest';
import { isRank, rankBetween } from './ranks.js';

/** A small seeded generator (mulberry32), so a failing run replays the same way. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Whether `rank` is a rank strictly between its neighbours (null: no neighbour). */
function fits(rank: string, before: string | null, after: string | null): boolean {
  return isRank(rank) && (before === null || before < rank) && (after === null || rank < after);
}

describe('isRank', () => {
  it.each(['i', '0i', '1', 'zz', 'a0b'])('accepts %j', (value) => {
    expect(isRank(value)).toBe(true);
  });

  it.each(['', '0', 'i0', 'I', 'i-', 'é', ' i'])('refuses %j', (value) => {
    expect(isRank(value)).toBe(false);
  });
});

describe('rankBetween', () => {
  it.each([
    [null, null, 'i'],
    // At an open end, one step past the neighbour.
    ['i', null, 'j'],
    ['i5', null, 'j'],
    ['zi', null, 'zj'],
    ['z', null, 'z1'],
    ['zz', null, 'zz1'],
    [null, 'i', 'h'],
    [null, 'b5', 'a'],
    [null, '2', '1'],
    [null, '1', '0z'],
    [null, '0z', '0y'],
    [null, '01', '00z'],
    // Between two neighbours, their midpoint.
    ['1', '2', '1i'],
    ['1', '1i', '19'],
    ['0i', '1', '0r'],
    ['49', '5', '4n'],
    ['az', 'b', 'azi'],
  ])('puts a rank between %j and %j: %j', (before, after, expected) => {
    const rank = rankBetween(before, after);
    expect(rank).toBe(expected);
    expect(fits(rank, before, after)).toBe(true);
  });

  it.each([
    ['b', 'a'],
    ['a', 'a'],
    ['i0', null],
    [null, ''],
    ['I', null],
  ])('refuses to rank between %j and %j', (before, after) => {
    expect(() => rankBetween(before, after)).toThrow(Error);
  });

  it('keeps a column in strict order through thousands of random moves', () => {
    const random = seeded(19);
    const column: string[] = [];
    let misplaced = 0;
    for (let step = 0; step < 3_000; step += 1) {
      // Take a task out once the column has some, then put one back anywhere in it.
      if (column.length > 25) column.splice(Math.floor(random() * column.length), 1);
      const at = Math.floor(random() * (column.length + 1));
      const before = column[at - 1] ?? null;
      const after = column[at] ?? null;
      const rank = rankBetween(before, after);
      if (!fits(rank, before, after)) misplaced += 1;
      column.splice(at, 0, rank);
    }
    expect(misplaced).toBe(0);
    expect(column).toEqual([...column].sort());
    expect(new Set(column).size).toBe(column.length);
  });

  it('always finds room, even when every task lands in the same gap', () => {
    let low = 'i';
    let high = 'j';
    for (let step = 0; step < 500; step += 1) {
      const rank = rankBetween(low, high);
      expect(fits(rank, low, high)).toBe(true);
      if (step % 2 === 0) low = rank;
      else high = rank;
    }
  });

  it('grows by a character only every 35 or so tasks added at one end', () => {
    let last: string | null = null;
    let first: string | null = null;
    const lasts: string[] = [];
    const firsts: string[] = [];
    for (let step = 0; step < 1_000; step += 1) {
      last = rankBetween(last, null);
      first = rankBetween(null, first);
      lasts.push(last);
      firsts.unshift(first);
    }
    expect(last!.length).toBeLessThanOrEqual(30);
    expect(first!.length).toBeLessThanOrEqual(30);
    expect(lasts).toEqual([...lasts].sort());
    expect(firsts).toEqual([...firsts].sort());
    expect(lasts.concat(firsts).every(isRank)).toBe(true);
  });
});
