import { describe, expect, it } from 'vitest';
import { Conflict } from './errors.js';
import {
  assertOwnerRemains,
  assertSlotLeft,
  isRefCode,
  joiningMembership,
  normalizeRefCode,
  parseRefCode,
  REF_CODE_ALPHABET,
  REF_CODE_LENGTH,
  promotedBy,
  refCodeFrom,
  slotsLeft,
} from './memberships.js';
import type { Membership } from './projects.js';

const AT = new Date('2026-12-09T10:00:00Z');
const LATER = new Date('2026-12-10T10:00:00Z');

function membership(overrides: Partial<Membership> = {}): Membership {
  return {
    id: 'm1',
    projectId: 'p1',
    userId: 'grace',
    role: 'member',
    roleId: null,
    refCode: 'K7QM2XRA',
    showOnPage: true,
    joinedAt: AT,
    leftAt: null,
    ...overrides,
  };
}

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

describe('joiningMembership', () => {
  const fresh = () => ({ id: 'm9', projectId: 'p1', userId: 'linus', refCode: 'ABCDEFGH' });

  it('makes a newcomer a joining member, for the role they were picked for (#94)', () => {
    expect(joiningMembership(null, fresh, 'r1', LATER)).toEqual({
      id: 'm9',
      projectId: 'p1',
      userId: 'linus',
      role: 'joining',
      roleId: 'r1',
      refCode: 'ABCDEFGH',
      showOnPage: false,
      joinedAt: LATER,
      leftAt: null,
    });
  });

  it('brings someone back on their old row, with its code, choosing the page again', () => {
    let made = 0;
    const previous = membership({ roleId: 'r1', leftAt: AT });
    const back = joiningMembership(
      previous,
      () => {
        made += 1;
        return fresh();
      },
      null,
      LATER,
    );
    expect(back).toEqual({
      ...previous,
      role: 'joining',
      roleId: null,
      showOnPage: false,
      joinedAt: LATER,
      leftAt: null,
    });
    expect(made).toBe(0);
  });
});

describe('promotedBy', () => {
  it('makes the joining members an agreement names members, and nobody else', () => {
    const memberships = [
      membership({ id: 'm1', userId: 'ada', role: 'owner' }),
      membership({ id: 'm2', userId: 'grace', role: 'joining', roleId: 'r1' }),
      membership({ id: 'm3', userId: 'linus', role: 'joining' }),
      membership({ id: 'm4', userId: 'alan', role: 'member' }),
    ];
    const promoted = promotedBy(memberships, new Set(['ada', 'grace', 'alan']));
    expect(promoted).toEqual([
      membership({ id: 'm2', userId: 'grace', role: 'member', roleId: 'r1' }),
    ]);
    expect(promotedBy(memberships, new Set())).toEqual([]);
  });
});

describe('slots', () => {
  const role = { id: 'r1', slots: 2 };

  it('counts the current members picked for the role, joining or not', () => {
    expect(slotsLeft(role, [])).toBe(2);
    expect(slotsLeft(role, [{ roleId: 'r1' }, { roleId: 'r2' }, { roleId: null }])).toBe(1);
    expect(slotsLeft(role, [{ roleId: 'r1' }, { roleId: 'r1' }])).toBe(0);
    // A role given fewer slots than it has people has none left, never fewer.
    expect(slotsLeft({ id: 'r1', slots: 1 }, [{ roleId: 'r1' }, { roleId: 'r1' }])).toBe(0);
  });

  it('refuses to pick someone for a role with no slot left', () => {
    expect(() => assertSlotLeft(1)).not.toThrow();
    expect(() => assertSlotLeft(0)).toThrow(Conflict);
    expect(() => assertSlotLeft(0)).toThrow(
      expect.objectContaining({ code: 'role_full' }) as unknown,
    );
  });
});
