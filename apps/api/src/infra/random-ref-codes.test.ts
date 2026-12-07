import { describe, expect, it } from 'vitest';
import { isRefCode } from '../domain/memberships.js';
import { SequentialRefCodes } from '../testing/sequential-ref-codes.js';
import { RandomRefCodes } from './random-ref-codes.js';

describe('RandomRefCodes', () => {
  it('draws valid codes that differ', () => {
    const codes = new RandomRefCodes();
    const drawn = Array.from({ length: 200 }, () => codes.next());
    for (const code of drawn) expect(isRefCode(code), code).toBe(true);
    expect(new Set(drawn).size).toBe(drawn.length);
  });
});

describe('SequentialRefCodes', () => {
  it('counts up through valid codes', () => {
    const codes = new SequentialRefCodes();
    expect([codes.next(), codes.next()]).toEqual(['22222223', '22222224']);
  });
});
