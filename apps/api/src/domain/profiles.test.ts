import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import {
  canSeeProfile,
  checkHandle,
  creatorProfileOf,
  isDiscoverable,
  normalizeSearchQuery,
  parseProfileChanges,
  parseSocialLinks,
  type ProfileChanges,
  searchRank,
  type SocialLink,
} from './profiles.js';
import { canonicalTimezone } from './timezones.js';
import type { User } from './users.js';

/** The field errors a profile change is refused with, as `path: code` pairs. */
function refusal(run: () => unknown): Record<string, string | undefined> {
  try {
    run();
  } catch (error) {
    if (!(error instanceof Validation)) throw error;
    return Object.fromEntries(error.fieldErrors.map((field) => [field.path, field.code]));
  }
  throw new Error('expected a Validation error');
}

const refusedChange = (changes: ProfileChanges) => refusal(() => parseProfileChanges(changes));
const refusedLinks = (links: SocialLink[]) => refusal(() => parseSocialLinks(links));

describe('checkHandle', () => {
  it.each([
    ['ada', 'ada'],
    ['@Ada.Lovelace', 'ada.lovelace'],
    ['  grace_h  ', 'grace_h'],
    ['a1b', 'a1b'],
    ['42', null],
    ['007', '007'],
    ['ada_', 'ada_'],
    ['a'.repeat(30), 'a'.repeat(30)],
  ])('takes %j as %j', (input, handle) => {
    const check = checkHandle(input);
    if (handle === null) {
      expect(check.ok).toBe(false);
    } else {
      expect(check).toEqual({ ok: true, handle });
    }
  });

  it.each([
    ['ab', 'A handle has 3 to 30 characters.'],
    ['a'.repeat(31), 'A handle has 3 to 30 characters.'],
    ['ada lovelace', 'Use only letters, digits, underscores and dots.'],
    ['ada-l', 'Use only letters, digits, underscores and dots.'],
    ['adá', 'Use only letters, digits, underscores and dots.'],
    ['_ada', 'Start with a letter or a digit.'],
    ['.ada', 'Start with a letter or a digit.'],
    ['ada.', 'A handle cannot end with a dot.'],
    ['ada..l', 'A handle cannot have two dots in a row.'],
  ])('refuses %j: %s', (input, message) => {
    expect(checkHandle(input)).toMatchObject({ ok: false, reason: 'invalid', message });
  });

  it.each(['admin', 'Support', '@claude', 'troupe', 'troupe_team', 'troupe.official'])(
    'keeps %j reserved',
    (input) => {
      expect(checkHandle(input)).toMatchObject({ ok: false, reason: 'reserved' });
    },
  );
});

describe('parseProfileChanges', () => {
  it('cleans and normalizes every field', () => {
    expect(
      parseProfileChanges({
        displayName: '  Ada\n  Lovelace‮ ',
        handle: '@Ada.L',
        bio: '  Math and engines.\r\nShort films too.\u0000  ',
        niches: [' Personal  Finance ', 'math', 'MATH', 'e-commerce', 'c++', 'k-pop'],
        timezone: 'america/new_york',
      }),
    ).toEqual({
      displayName: 'Ada Lovelace',
      handle: 'ada.l',
      bio: 'Math and engines.\nShort films too.',
      niches: ['personal finance', 'math', 'e-commerce', 'c++', 'k-pop'],
      timezone: 'America/New_York',
    });
  });

  it('removes the bio when it is null or only whitespace, and leaves out what was not sent', () => {
    expect(parseProfileChanges({ bio: null })).toEqual({ bio: null });
    expect(parseProfileChanges({ bio: ' \n ' })).toEqual({ bio: null });
    expect(parseProfileChanges({})).toEqual({});
    expect(parseProfileChanges({ niches: [] })).toEqual({ niches: [] });
  });

  it('keeps names in any script, up to 80 characters', () => {
    expect(parseProfileChanges({ displayName: 'Zoë 李 😀' }).displayName).toBe('Zoë 李 😀');
    expect(parseProfileChanges({ displayName: '😀'.repeat(80) }).displayName).toHaveLength(160);
  });

  it('reports every problem at once, each with its own code', () => {
    const error = (() => {
      try {
        parseProfileChanges({
          displayName: ' ​ ',
          handle: 'admin',
          bio: 'x'.repeat(501),
          niches: ['ok', 'x', 'no#tags'],
          timezone: '+02:00',
        });
      } catch (caught) {
        return caught;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(Validation);
    expect(error).toMatchObject({ code: 'profile_invalid' });
    expect(
      refusedChange({
        displayName: ' ​ ',
        handle: 'admin',
        bio: 'x'.repeat(501),
        niches: ['ok', 'x', 'no#tags'],
        timezone: '+02:00',
      }),
    ).toEqual({
      displayName: 'display_name_empty',
      handle: 'handle_reserved',
      bio: 'bio_too_long',
      'niches.1': 'niche_invalid',
      'niches.2': 'niche_invalid',
      timezone: 'timezone_unknown',
    });
  });

  it.each([
    [{ displayName: 'a'.repeat(81) }, { displayName: 'display_name_too_long' }],
    [{ handle: 'a b' }, { handle: 'handle_invalid' }],
    [
      { niches: Array.from({ length: 11 }, (_, index) => `niche ${index}`) },
      { niches: 'too_many_niches' },
    ],
    [{ niches: ['-dash'] }, { 'niches.0': 'niche_invalid' }],
    [{ niches: ['a'.repeat(31)] }, { 'niches.0': 'niche_invalid' }],
    [{ timezone: 'Europe/Lndon' }, { timezone: 'timezone_unknown' }],
    [{ timezone: '' }, { timezone: 'timezone_unknown' }],
  ] as const)('refuses %j', (changes, errors) => {
    expect(refusedChange(changes)).toEqual(errors);
  });

  it('counts repeated niches once against the limit', () => {
    const niches = [...Array.from({ length: 10 }, (_, index) => `niche ${index}`), 'NICHE 0'];
    expect(parseProfileChanges({ niches }).niches).toHaveLength(10);
  });
});

describe('parseProfileChanges: the drawn avatar', () => {
  it('keeps a picked avatar as its address, and null goes back to the logo', () => {
    expect(parseProfileChanges({ avatar: { character: 'editor', tone: 2, version: 'm' } })).toEqual(
      {
        avatarUrl: 'troupe:avatar/editor/2/m',
      },
    );
    expect(parseProfileChanges({ avatar: null })).toEqual({ avatarUrl: null });
  });

  it('refuses a character, tone or version that does not exist', () => {
    for (const avatar of [
      { character: 'pirate', tone: 0, version: 'f' as const },
      { character: 'cook', tone: 5, version: 'f' as const },
      { character: 'cook', tone: 1.5, version: 'f' as const },
      { character: 'cook', tone: 1, version: 'x' as 'f' },
    ]) {
      expect(() => parseProfileChanges({ avatar })).toThrow(
        expect.objectContaining({ code: 'profile_invalid' }),
      );
    }
  });
});

describe('canonicalTimezone', () => {
  it.each([
    ['UTC', 'UTC'],
    ['Europe/London', 'Europe/London'],
    [' asia/tokyo ', 'Asia/Tokyo'],
    ['america/argentina/salta', 'America/Argentina/Salta'],
  ])('spells %j as %j', (input, timezone) => {
    expect(canonicalTimezone(input)).toBe(timezone);
  });

  it.each(['+02:00', '-0500', 'Mars/Olympus', 'Europe/', '../etc', 'x'.repeat(65)])(
    'refuses %j',
    (input) => {
      expect(canonicalTimezone(input)).toBeNull();
    },
  );
});

describe('parseSocialLinks', () => {
  it('keeps the order and normalizes each URL', () => {
    expect(
      parseSocialLinks([
        { platform: 'instagram', url: ' https://Instagram.com/ada ' },
        { platform: 'youtube', url: 'https://youtu.be/abc' },
        { platform: 'x', url: 'https://twitter.com/ada' },
        { platform: 'substack', url: 'https://ada.substack.com' },
        { platform: 'website', url: 'https://ada.example.com/films?ref=troupe' },
      ]),
    ).toEqual([
      { platform: 'instagram', url: 'https://instagram.com/ada' },
      { platform: 'youtube', url: 'https://youtu.be/abc' },
      { platform: 'x', url: 'https://twitter.com/ada' },
      { platform: 'substack', url: 'https://ada.substack.com/' },
      { platform: 'website', url: 'https://ada.example.com/films?ref=troupe' },
    ]);
    expect(parseSocialLinks([])).toEqual([]);
  });

  it.each([
    [{ platform: 'website', url: 'http://ada.example.com' }, 'url_not_https'],
    [{ platform: 'website', url: 'javascript:alert(1)' }, 'url_not_https'],
    [{ platform: 'website', url: 'ada.example.com' }, 'url_invalid'],
    [{ platform: 'website', url: 'https://ada:secret@ada.example.com' }, 'url_invalid'],
    [{ platform: 'website', url: 'https://192.168.0.1/admin' }, 'url_invalid'],
    [{ platform: 'website', url: 'https://[::1]/' }, 'url_invalid'],
    [{ platform: 'website', url: 'https://localhost/' }, 'url_invalid'],
    [{ platform: 'website', url: `https://ada.example.com/${'a'.repeat(500)}` }, 'url_too_long'],
    [
      { platform: 'instagram', url: 'https://instagram.com.evil.example/ada' },
      'url_wrong_platform',
    ],
    [{ platform: 'instagram', url: 'https://notinstagram.com/ada' }, 'url_wrong_platform'],
    [{ platform: 'tiktok', url: 'https://www.youtube.com/@ada' }, 'url_wrong_platform'],
  ] as const)('refuses %j as %s', (link, code) => {
    expect(refusedLinks([link])).toEqual({ 'links.0.url': code });
  });

  it('refuses the same link twice, and more than ten links', () => {
    expect(
      refusedLinks([
        { platform: 'x', url: 'https://x.com/ada' },
        { platform: 'x', url: 'https://X.com/ada' },
      ]),
    ).toEqual({ 'links.1.url': 'duplicate_link' });
    const many = Array.from({ length: 11 }, (_, index) => ({
      platform: 'website' as const,
      url: `https://ada.example.com/${index}`,
    }));
    expect(refusedLinks(many)).toEqual({ links: 'too_many_links' });
  });
});

describe('what other creators see', () => {
  const user: User = {
    id: '00000000-0000-7000-8000-000000000001',
    clerkUserId: 'user_ada',
    email: 'ada@example.com',
    emailVerified: true,
    displayName: 'Ada Lovelace',
    displayNameChosen: true,
    handle: 'ada.l',
    avatarUrl: null,
    bio: 'Math.',
    niches: ['math'],
    timezone: 'Europe/London',
    deletedAt: null,
    clerkUpdatedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    version: 3,
  };

  it('shows public fields only: never the email or the account', () => {
    if (!isDiscoverable(user)) throw new Error('expected a discoverable user');
    const links = [{ platform: 'x', url: 'https://x.com/ada' }] as const;
    expect(creatorProfileOf(user, links)).toEqual({
      id: user.id,
      handle: 'ada.l',
      displayName: 'Ada Lovelace',
      avatarUrl: null,
      bio: 'Math.',
      niches: ['math'],
      socialLinks: links,
      timezone: 'Europe/London',
    });
  });

  it('finds only creators with a handle who are not deleted', () => {
    expect(isDiscoverable(user)).toBe(true);
    expect(isDiscoverable({ ...user, handle: null })).toBe(false);
    expect(isDiscoverable({ ...user, deletedAt: new Date() })).toBe(false);
  });

  const viewer = '00000000-0000-7000-8000-000000000002';
  const deleted = { ...user, handle: null, deletedAt: new Date('2026-02-01T00:00:00.000Z') };

  // Leaving a project, or an application closing, is the store's part: it reports sharing from
  // current memberships only, and reviewing from open applications only.
  const none = { shareProject: false, reviewsApplication: false };
  it.each([
    ['their own profile', true, { viewerId: user.id, person: user, ...none }],
    ['a co-member', true, { viewerId: viewer, person: user, ...none, shareProject: true }],
    [
      'someone applying to a project they own',
      true,
      { viewerId: viewer, person: user, ...none, reviewsApplication: true },
    ],
    ['someone they share no project with', false, { viewerId: viewer, person: user, ...none }],
    [
      'a deleted co-member',
      false,
      { viewerId: viewer, person: deleted, ...none, shareProject: true },
    ],
    [
      'a deleted applicant',
      false,
      { viewerId: viewer, person: deleted, ...none, reviewsApplication: true },
    ],
    ['their own deleted account', false, { viewerId: user.id, person: deleted, ...none }],
    [
      'a co-member without a handle',
      false,
      { viewerId: viewer, person: { ...user, handle: null }, ...none, shareProject: true },
    ],
  ])('a viewer looking at %s sees it: %s', (_case, visible, viewing) => {
    expect(canSeeProfile(viewing)).toBe(visible);
  });

  it('ranks the exact handle, then a handle prefix, then any match', () => {
    const ranked = { ...user, handle: 'ada.l' };
    expect(searchRank(ranked, 'ada.l')).toBe(0);
    expect(searchRank(ranked, 'ada')).toBe(1);
    expect(searchRank(ranked, '.l')).toBe(2);
    expect(searchRank(ranked, 'lovelace')).toBe(2);
    expect(searchRank(ranked, 'grace')).toBeNull();
    expect(normalizeSearchQuery('  @Ada   Love ')).toBe('ada love');
  });
});
