import { describe, expect, it } from 'vitest';
import {
  type Credit,
  type CreditCandidate,
  creditNotFound,
  creditReleasedOn,
  creditRoleTitle,
  earnsCredit,
  MEMBER_TITLE,
  newCredit,
  ORGANIZER_TITLE,
  shownCredit,
} from './credits.js';
import { NotFound } from './errors.js';
import type { Role } from './projects.js';

const at = new Date('2027-03-01T15:00:00.000Z');
const left = new Date('2027-02-01T10:00:00.000Z');

describe('earnsCredit', () => {
  const candidate = (
    role: Role,
    overrides: { leftAt?: Date | null; deleted?: boolean; approvedPart?: boolean } = {},
  ): CreditCandidate => ({
    membership: { role, leftAt: overrides.leftAt ?? null },
    deleted: overrides.deleted ?? false,
    approvedPart: overrides.approvedPart ?? false,
  });

  it.each([
    ['an owner still in it', candidate('owner'), true],
    ['a member still in it', candidate('member'), true],
    ['a member with approved parts', candidate('member', { approvedPart: true }), true],
    ['someone still joining, who never agreed the terms', candidate('joining'), false],
    [
      'someone who left after an approved part',
      candidate('member', { leftAt: left, approvedPart: true }),
      true,
    ],
    [
      'an owner who left after an approved part',
      candidate('owner', { leftAt: left, approvedPart: true }),
      true,
    ],
    ['someone who left without an approved part', candidate('member', { leftAt: left }), false],
    ['a deleted account, still a member', candidate('member', { deleted: true }), false],
    [
      'a deleted account that left after an approved part',
      candidate('member', { leftAt: left, approvedPart: true, deleted: true }),
      false,
    ],
  ] as const)('%s: %s', (_case, given, expected) => {
    expect(earnsCredit(given)).toBe(expected);
  });
});

describe('creditRoleTitle', () => {
  const editor = '00000000-0000-7000-8000-000000000001';
  const titles = new Map([[editor, 'Editor']]);

  it.each([
    ['the role an owner was picked for', { role: 'owner', roleId: editor }, 'Editor'],
    ['the role a member was picked for', { role: 'member', roleId: editor }, 'Editor'],
    ['an owner who started the project', { role: 'owner', roleId: null }, ORGANIZER_TITLE],
    ['a member who was invited', { role: 'member', roleId: null }, MEMBER_TITLE],
    [
      'a role the project no longer has',
      { role: 'member', roleId: '00000000-0000-7000-8000-000000000002' },
      MEMBER_TITLE,
    ],
  ] as const)('%s: %s', (_case, membership, expected) => {
    expect(creditRoleTitle(membership, titles)).toBe(expected);
  });
});

describe('creditReleasedOn', () => {
  it('is the release date the terms agreed, whenever the project was completed', () => {
    expect(creditReleasedOn({ releaseDate: '2027-04-15' }, at, 'Asia/Tokyo')).toBe('2027-04-15');
  });

  it("is otherwise the day it was completed, in the project's time zone", () => {
    const evening = new Date('2027-03-01T23:30:00.000Z');
    expect(creditReleasedOn({ releaseDate: null }, evening, 'UTC')).toBe('2027-03-01');
    expect(creditReleasedOn({ releaseDate: null }, evening, 'Asia/Tokyo')).toBe('2027-03-02');
    expect(creditReleasedOn(null, evening, 'America/Vancouver')).toBe('2027-03-01');
    expect(creditReleasedOn(null, new Date('2027-03-01T03:00:00.000Z'), 'America/Vancouver')).toBe(
      '2027-02-28',
    );
  });

  it('falls back to UTC for a time zone that is not known', () => {
    expect(creditReleasedOn(null, at, 'Mars/Olympus_Mons')).toBe('2027-03-01');
  });
});

describe('a credit', () => {
  const base = {
    id: '00000000-0000-7000-8000-000000000010',
    userId: '00000000-0000-7000-8000-000000000011',
    projectId: '00000000-0000-7000-8000-000000000012',
    projectTitle: 'Night Market',
    roleTitle: 'Editor',
    releasedOn: '2027-03-01',
    refCode: 'GRC23456',
  };

  it('is shown when made', () => {
    expect(newCredit(base, at)).toEqual<Credit>({
      ...base,
      hidden: false,
      createdAt: at,
      updatedAt: at,
    });
  });

  it('is hidden or shown again by its member, and the same choice changes nothing', () => {
    const made = newCredit(base, at);
    const later = new Date('2027-03-02T10:00:00.000Z');
    const hidden = shownCredit(made, true, later);
    expect(hidden).toEqual({ ...made, hidden: true, updatedAt: later });
    expect(shownCredit(hidden, true, new Date('2027-03-03T10:00:00.000Z'))).toBe(hidden);
    expect(shownCredit(hidden, false, at)).toEqual({ ...made, updatedAt: at });
    expect(shownCredit(made, false, later)).toBe(made);
  });

  it('is not found as itself', () => {
    const error = creditNotFound();
    expect(error).toBeInstanceOf(NotFound);
    expect(error.code).toBe('credit_not_found');
  });
});
