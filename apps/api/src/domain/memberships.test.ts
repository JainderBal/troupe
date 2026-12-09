import { describe, expect, it } from 'vitest';
import { Conflict } from './errors.js';
import {
  assertOwnerRemains,
  isRefCode,
  normalizeRefCode,
  parseRefCode,
  REF_CODE_ALPHABET,
  REF_CODE_LENGTH,
  refCodeFrom,
} from './memberships.js';

describe('referral codes', () => {
  it('use 30 characters with no look-alikes', () => {
    expect(REF_CODE_ALPHABET).toHaveLength(30);
    expect(new Set(REF_CODE_ALPHABET).size).toBe(30);
    for (const lookAlike of '01ILOU') expect(REF_CODE_ALPHABET).not.toContain(lookAlike);
  });

  it('are built from alphabet positions', () => {
    expect(refCodeFrom([0, 1, 2, 3, 4, 5, 6, 29])).toBe('23456789'.slice(0, 7) + 'Z');
    expect(() => refCodeFrom([0, 1])).toThrow(RangeError);
    expect(() => refCodeFrom([0, 1, 2, 3, 4, 5, 6, 30])).toThrow(RangeError);
  });

  it('are recognized as typed: any case, with spaces or dashes', () => {
    expect(normalizeRefCode(' k7qm-2xra ')).toBe('K7QM2XRA');
    expect(isRefCode(normalizeRefCode('k7qm 2xra'))).toBe(true);
    for (const code of ['K7QM2XR', 'K7QM2XRAA', 'K7QM2XR0', 'K7QM2XRI', 'k7qm2xra']) {
      expect(isRefCode(code), code).toBe(false);
    }
    expect(REF_CODE_LENGTH).toBe(8);
  });

  it.each([
    ['K7QM2XRA', 'K7QM2XRA'],
    [' k7qm-2xra ', 'K7QM2XRA'],
    ['K7QM2XR0', null],
    ['K7QM2XRA?', null],
    ['', null],
    [null, null],
    [undefined, null],
  ])('reads the ref %j as %j, and anything malformed as none', (input, expected) => {
    expect(parseRefCode(input)).toBe(expected);
  });
});

describe('assertOwnerRemains', () => {
  it('allows a change that leaves an owner, and refuses one that leaves none', () => {
    expect(() => {
      assertOwnerRemains(1);
    }).not.toThrow();
    expect(() => {
      assertOwnerRemains(0);
    }).toThrow(Conflict);
  });
});
