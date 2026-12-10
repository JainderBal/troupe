import { describe, expect, it } from 'vitest';
import { NotFound } from './errors.js';
import type { Project, Role as MemberRole } from './projects.js';
import {
  isPageToken,
  type PageMember,
  pageNotFound,
  publicPage,
  VISIT_HISTORY_DAYS,
  VISIT_WINDOW_MS,
} from './public-pages.js';
import type { Role } from './roles.js';

const AT = new Date('2026-12-01T09:00:00.000Z');

const PROJECT: Project = {
  id: '00000000-0000-7000-8000-0000000000aa',
  title: 'Night Market',
  description: 'A short film shot across two channels.',
  pitchVideoUrl: 'https://www.youtube.com/watch?v=pitch',
  plan: 'The whole plan: scenes, dates and who shoots what.',
  timezone: 'America/Toronto',
  status: 'forming',
  activatedAt: null,
  completedAt: null,
  cancelledAt: null,
  pageStatus: 'open',
  pageToken: 'a'.repeat(22),
  pageOpenedAt: AT,
  pageClosedAt: null,
  createdBy: '00000000-0000-7000-8000-000000000001',
  createdAt: AT,
  updatedAt: AT,
  version: 1,
};

const EDITOR_ID = '00000000-0000-7000-8000-000000000301';
const RUNNER_ID = '00000000-0000-7000-8000-000000000303';

function member(
  n: number,
  name: string,
  role: MemberRole,
  showOnPage: boolean,
  roleId: string | null = null,
): PageMember & { membership: { id: string; userId: string; refCode: string } } {
  return {
    membership: {
      id: `00000000-0000-7000-8000-00000000010${n}`,
      userId: `00000000-0000-7000-8000-00000000020${n}`,
      role,
      roleId,
      refCode: `K7QM2XR${'ABCDE'[n]}`,
      showOnPage,
    },
    user: { displayName: name, avatarUrl: `https://img.example.com/${name}.png` },
  };
}

function role(overrides: Partial<Role> = {}): Role {
  return {
    id: EDITOR_ID,
    projectId: PROJECT.id,
    title: 'Editor',
    description: 'Cuts the film.',
    pay: { kind: 'share', bps: 1_000 },
    slots: 2,
    adultsOnly: true,
    inPerson: false,
    location: null,
    questions: ['What have you cut before?'],
    videoRequired: true,
    status: 'open',
    position: 'i',
    createdAt: AT,
    updatedAt: AT,
    version: 3,
    ...overrides,
  };
}

describe('publicPage', () => {
  const members = [
    member(0, 'Ada', 'owner', false),
    member(1, 'Grace', 'member', true, RUNNER_ID),
    member(2, 'Linus', 'member', false),
    member(3, 'Barbara', 'owner', true),
    // Picked for a role (#94), and not on the team until the terms name them.
    member(4, 'Alan', 'joining', true, EDITOR_ID),
  ];

  it('shows the pitch, every owner, and only the members who chose to be shown', () => {
    const page = publicPage(PROJECT, members, []);
    expect(page).toEqual({
      title: 'Night Market',
      description: 'A short film shot across two channels.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=pitch',
      owners: [
        { displayName: 'Ada', avatarUrl: 'https://img.example.com/Ada.png' },
        { displayName: 'Barbara', avatarUrl: 'https://img.example.com/Barbara.png' },
      ],
      members: [{ displayName: 'Grace', avatarUrl: 'https://img.example.com/Grace.png' }],
      roles: [],
      campaign: null,
      offers: [],
    });
  });

  it('lists the open roles in order, as applicants read them, with the slots nobody fills', () => {
    const editor = role();
    const closed = role({ id: '00000000-0000-7000-8000-000000000302', status: 'closed' });
    const runner = role({
      id: RUNNER_ID,
      title: 'Runner',
      description: null,
      pay: { kind: 'credit' },
      slots: 1,
      adultsOnly: false,
      inPerson: true,
      location: 'Toronto',
      questions: [],
      videoRequired: false,
      position: 'r',
    });
    const page = publicPage(PROJECT, members, [editor, closed, runner]);
    expect(page.roles).toEqual([
      {
        id: editor.id,
        title: 'Editor',
        description: 'Cuts the film.',
        pay: { kind: 'share', bps: 1_000 },
        slots: 2,
        slotsLeft: 1,
        adultsOnly: true,
        inPerson: false,
        location: null,
        questions: ['What have you cut before?'],
        videoRequired: true,
      },
      {
        id: runner.id,
        title: 'Runner',
        description: null,
        pay: { kind: 'credit' },
        slots: 1,
        slotsLeft: 0,
        adultsOnly: false,
        inPerson: true,
        location: 'Toronto',
        questions: [],
        videoRequired: false,
      },
    ]);
  });

  it('holds nothing from the private workspace', () => {
    const page = publicPage(PROJECT, members, [role()]);
    const json = JSON.stringify(page);
    const secrets = [
      PROJECT.id,
      PROJECT.plan ?? '',
      PROJECT.pageToken ?? '',
      PROJECT.createdBy,
      PROJECT.timezone,
      ...members.flatMap(({ membership }) => [
        membership.id,
        membership.userId,
        membership.refCode,
      ]),
    ];
    for (const secret of secrets) expect(json).not.toContain(secret);
    const keys = new Set<string>();
    JSON.parse(json, (key: string, value: unknown) => {
      keys.add(key);
      return value;
    });
    for (const key of [
      'plan',
      'email',
      'userId',
      'projectId',
      'memberId',
      'membershipId',
      'refCode',
      'pageToken',
      'handle',
      'createdBy',
      'status',
      'position',
      'version',
    ]) {
      expect(keys.has(key), key).toBe(false);
    }
  });

  it('gives an empty description rather than none, which an open page never has', () => {
    expect(publicPage({ ...PROJECT, description: null }, [], []).description).toBe('');
  });
});

describe('page tokens', () => {
  it.each([
    ['a'.repeat(22), true],
    ['Ab0_-'.repeat(4) + 'zZ', true],
    ['a'.repeat(21), false],
    ['a'.repeat(23), false],
    [`${'a'.repeat(21)}=`, false],
    [`${'a'.repeat(21)}+`, false],
    [`${'a'.repeat(21)}/`, false],
    ['', false],
  ])('%j could be one: %s', (token, expected) => {
    expect(isPageToken(token)).toBe(expected);
  });

  it('has one 404 for every link that opens nothing', () => {
    const error = pageNotFound();
    expect(error).toBeInstanceOf(NotFound);
    expect(error.code).toBe('page_not_found');
  });
});

describe('visits', () => {
  it('counts a visitor once an hour, and shows owners 90 days', () => {
    expect(VISIT_WINDOW_MS).toBe(3_600_000);
    expect(VISIT_HISTORY_DAYS).toBe(90);
  });
});
