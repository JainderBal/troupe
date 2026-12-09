import { describe, expect, it } from 'vitest';
import { DomainError, InvalidState, Validation } from './errors.js';
import {
  checkPitchChange,
  closePage,
  DRAFT_PAGE,
  MAX_PITCH_VIDEO_URL_LENGTH,
  MAX_PROJECT_DESCRIPTION_LENGTH,
  MAX_PROJECT_PLAN_LENGTH,
  MAX_PROJECT_TITLE_LENGTH,
  openPage,
  type PageStatus,
  type ProjectFields,
  type ProjectPage,
  parseNewProject,
  parseProjectChanges,
  pitchFingerprintText,
  rotatePage,
} from './projects.js';

/** The error it threw, or a failure if it did not throw. */
function thrown(work: () => unknown): DomainError {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return error as DomainError;
  }
  throw new Error('expected it to throw');
}

/** The field errors' paths and codes of a `project_invalid` error. */
function fieldErrors(work: () => unknown) {
  const error = thrown(work);
  expect(error).toBeInstanceOf(Validation);
  expect(error.code).toBe('project_invalid');
  return (error as Validation).fieldErrors.map(({ path, code }) => ({ path, code }));
}

/** A link of exactly `length` characters. */
function linkOf(length: number): string {
  const start = 'https://example.com/';
  return start + 'v'.repeat(length - start.length);
}

describe('parseNewProject', () => {
  it('cleans the fields it is given and leaves the rest out', () => {
    expect(parseNewProject({ title: '  Spring​ launch \n' })).toEqual({
      title: 'Spring launch',
    });
    expect(
      parseNewProject({
        title: 'Launch',
        description: '  Two channels,\r\none film.  ',
        pitchVideoUrl: ' https://www.youtube.com/watch?v=abc123 ',
        plan: '  Line one\r\n\r\n\r\nLine two  ',
        timezone: 'europe/london',
      }),
    ).toEqual({
      title: 'Launch',
      description: 'Two channels,\none film.',
      pitchVideoUrl: 'https://www.youtube.com/watch?v=abc123',
      plan: 'Line one\n\n\nLine two',
      timezone: 'Europe/London',
    });
  });

  it('needs a title', () => {
    expect(fieldErrors(() => parseNewProject({ title: ' ​ ' }))).toEqual([
      { path: 'title', code: 'title_empty' },
    ]);
  });
});

describe('parseProjectChanges', () => {
  it.each(['description', 'pitchVideoUrl', 'plan'] as const)(
    'removes the %s when it is null or blank',
    (field) => {
      expect(parseProjectChanges({ [field]: null })).toEqual({ [field]: null });
      expect(parseProjectChanges({ [field]: '  \n ' })).toEqual({ [field]: null });
    },
  );

  it('counts characters, not UTF-16 units, against the limits', () => {
    const title = '🎬'.repeat(MAX_PROJECT_TITLE_LENGTH);
    const description = '🎬'.repeat(MAX_PROJECT_DESCRIPTION_LENGTH);
    const plan = '🎬'.repeat(MAX_PROJECT_PLAN_LENGTH);
    expect(parseProjectChanges({ title, description, plan })).toEqual({ title, description, plan });
  });

  it('takes a video link up to its own limit, longer than other links', () => {
    const pitchVideoUrl = linkOf(MAX_PITCH_VIDEO_URL_LENGTH);
    expect(parseProjectChanges({ pitchVideoUrl })).toEqual({ pitchVideoUrl });
  });

  it.each([
    ['http://example.com/pitch', 'url_not_https'],
    ['youtube.com/watch?v=abc123', 'url_invalid'],
    ['https://localhost/pitch', 'url_invalid'],
  ])('refuses the video link %j (%s)', (pitchVideoUrl, code) => {
    expect(fieldErrors(() => parseProjectChanges({ pitchVideoUrl }))).toEqual([
      { path: 'pitchVideoUrl', code },
    ]);
  });

  it('reports every broken rule at once', () => {
    expect(
      fieldErrors(() =>
        parseProjectChanges({
          title: 'x'.repeat(MAX_PROJECT_TITLE_LENGTH + 1),
          description: 'x'.repeat(MAX_PROJECT_DESCRIPTION_LENGTH + 1),
          pitchVideoUrl: linkOf(MAX_PITCH_VIDEO_URL_LENGTH + 1),
          plan: 'x'.repeat(MAX_PROJECT_PLAN_LENGTH + 1),
          timezone: 'Mars/Olympus_Mons',
        }),
      ),
    ).toEqual([
      { path: 'title', code: 'title_too_long' },
      { path: 'description', code: 'description_too_long' },
      { path: 'pitchVideoUrl', code: 'url_too_long' },
      { path: 'plan', code: 'plan_too_long' },
      { path: 'timezone', code: 'timezone_unknown' },
    ]);
  });

  it('uses the field message when only one rule is broken', () => {
    expect(() => parseProjectChanges({ timezone: '+05:30' })).toThrow(
      'Use a time zone name such as Europe/London or America/New_York.',
    );
  });
});

describe('the project page', () => {
  const openedAt = new Date('2026-12-01T10:00:00Z');
  const closedAt = new Date('2026-12-04T10:00:00Z');
  const now = new Date('2026-12-08T10:00:00Z');
  const token = 'a'.repeat(22);
  const newToken = 'b'.repeat(22);
  const pages: Record<PageStatus, ProjectPage> = {
    draft: DRAFT_PAGE,
    open: { pageStatus: 'open', pageToken: token, pageOpenedAt: openedAt, pageClosedAt: null },
    closed: {
      pageStatus: 'closed',
      pageToken: token,
      pageOpenedAt: openedAt,
      pageClosedAt: closedAt,
    },
  };
  const actions = {
    open: (page: ProjectPage) => openPage({ ...page, description: 'The idea.' }, now, newToken),
    close: (page: ProjectPage) => closePage(page, now),
    rotate: (page: ProjectPage) => rotatePage(page, newToken),
  };

  // [from, action, the page after, or the code of the InvalidState it throws]
  it.each<[PageStatus, keyof typeof actions, ProjectPage | string]>([
    [
      'draft',
      'open',
      { pageStatus: 'open', pageToken: newToken, pageOpenedAt: now, pageClosedAt: null },
    ],
    ['draft', 'close', 'page_not_opened'],
    ['draft', 'rotate', 'page_not_opened'],
    ['open', 'open', pages.open],
    ['open', 'close', { ...pages.open, pageStatus: 'closed', pageClosedAt: now }],
    ['open', 'rotate', { ...pages.open, pageToken: newToken }],
    [
      'closed',
      'open',
      { pageStatus: 'open', pageToken: token, pageOpenedAt: now, pageClosedAt: null },
    ],
    ['closed', 'close', pages.closed],
    ['closed', 'rotate', { ...pages.closed, pageToken: newToken }],
  ])('from %s, %s gives %j', (from, action, expected) => {
    if (typeof expected === 'string') {
      const error = thrown(() => actions[action](pages[from]));
      expect(error).toBeInstanceOf(InvalidState);
      expect(error.code).toBe(expected);
    } else {
      expect(actions[action](pages[from])).toEqual(expected);
    }
  });

  it.each<PageStatus>(['draft', 'closed'])('needs a description to open a %s page', (from) => {
    const error = thrown(() => openPage({ ...pages[from], description: null }, now, newToken));
    expect(error).toBeInstanceOf(Validation);
    expect(error.code).toBe('page_needs_description');
    expect((error as Validation).fieldErrors).toMatchObject([{ path: 'description' }]);
  });

  describe('checkPitchChange', () => {
    it('keeps the description of an open page', () => {
      expect(thrown(() => checkPitchChange(pages.open, { description: null })).code).toBe(
        'page_needs_description',
      );
    });

    it.each<[PageStatus, ProjectFields]>([
      ['draft', { description: null }],
      ['closed', { description: null }],
      ['open', { description: 'A sharper idea.' }],
      ['open', { pitchVideoUrl: null, plan: null }],
    ])('lets a %s page take %j', (from, changes) => {
      expect(() => checkPitchChange(pages[from], changes)).not.toThrow();
    });
  });
});

describe('pitchFingerprintText', () => {
  it('lists the description, the plan and the video link, in that order', () => {
    expect(
      pitchFingerprintText({
        description: 'Two channels, one film.',
        plan: 'Week one: scripts.',
        pitchVideoUrl: 'https://example.com/pitch',
      }),
    ).toBe('["Two channels, one film.","Week one: scripts.","https://example.com/pitch"]');
    expect(pitchFingerprintText({ description: null, plan: null, pitchVideoUrl: null })).toBe(
      '[null,null,null]',
    );
  });

  it('keeps the fields apart, so moving text from one to another changes it', () => {
    expect(pitchFingerprintText({ description: 'ab', plan: null, pitchVideoUrl: null })).not.toBe(
      pitchFingerprintText({ description: 'a', plan: 'b', pitchVideoUrl: null }),
    );
  });
});
