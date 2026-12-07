import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import {
  MAX_PROJECT_STORY_LENGTH,
  MAX_PROJECT_TITLE_LENGTH,
  parseNewProject,
  parseProjectChanges,
} from './projects.js';

function fieldErrors(work: () => unknown) {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(Validation);
    const validation = error as Validation;
    expect(validation.code).toBe('project_invalid');
    return validation.fieldErrors.map(({ path, code }) => ({ path, code }));
  }
  throw new Error('Expected a validation error.');
}

describe('parseNewProject', () => {
  it('cleans the fields it is given and leaves the rest out', () => {
    expect(parseNewProject({ title: '  Spring​ launch \n' })).toEqual({
      title: 'Spring launch',
    });
    expect(
      parseNewProject({
        title: 'Launch',
        story: '  Line one\r\n\r\n\r\nLine two  ',
        timezone: 'europe/london',
      }),
    ).toEqual({ title: 'Launch', story: 'Line one\n\n\nLine two', timezone: 'Europe/London' });
  });

  it('needs a title', () => {
    expect(fieldErrors(() => parseNewProject({ title: ' ​ ' }))).toEqual([
      { path: 'title', code: 'title_empty' },
    ]);
  });
});

describe('parseProjectChanges', () => {
  it('removes the story when it is null or blank', () => {
    expect(parseProjectChanges({ story: null })).toEqual({ story: null });
    expect(parseProjectChanges({ story: '  \n ' })).toEqual({ story: null });
  });

  it('counts characters, not UTF-16 units, against the limits', () => {
    const title = '🎬'.repeat(MAX_PROJECT_TITLE_LENGTH);
    expect(parseProjectChanges({ title })).toEqual({ title });
  });

  it('reports every broken rule at once', () => {
    expect(
      fieldErrors(() =>
        parseProjectChanges({
          title: 'x'.repeat(MAX_PROJECT_TITLE_LENGTH + 1),
          story: 'x'.repeat(MAX_PROJECT_STORY_LENGTH + 1),
          timezone: 'Mars/Olympus_Mons',
        }),
      ),
    ).toEqual([
      { path: 'title', code: 'title_too_long' },
      { path: 'story', code: 'story_too_long' },
      { path: 'timezone', code: 'timezone_unknown' },
    ]);
  });

  it('uses the field message when only one rule is broken', () => {
    expect(() => parseProjectChanges({ timezone: '+05:30' })).toThrow(
      'Use a time zone name such as Europe/London or America/New_York.',
    );
  });
});
