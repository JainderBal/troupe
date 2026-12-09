import { describe, expect, it } from 'vitest';
import { DomainError, Validation } from './errors.js';
import {
  MAX_PITCH_VIDEO_URL_LENGTH,
  MAX_PROJECT_DESCRIPTION_LENGTH,
  MAX_PROJECT_PLAN_LENGTH,
  MAX_PROJECT_TITLE_LENGTH,
  parseNewProject,
  parseProjectChanges,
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
