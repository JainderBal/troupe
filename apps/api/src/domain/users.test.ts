import { describe, expect, it } from 'vitest';
import { displayNameFrom, MAX_DISPLAY_NAME_LENGTH } from './users.js';

const none = { firstName: null, lastName: null, username: null, email: null };

describe('displayNameFrom', () => {
  it.each([
    [{ ...none, firstName: 'Ada', lastName: 'Lovelace', username: 'ada' }, 'Ada Lovelace'],
    [{ ...none, firstName: '  Ada  ', email: 'x@example.com' }, 'Ada'],
    [{ ...none, lastName: 'Lovelace' }, 'Lovelace'],
    [{ ...none, firstName: '   ', username: 'countess' }, 'countess'],
    [{ ...none, email: 'ada.l@example.com' }, 'ada.l'],
    [{ ...none, firstName: 'Ada\n\tByron', lastName: '' }, 'Ada Byron'],
    [none, 'Creator'],
  ])('names %j as %j', (parts, expected) => {
    expect(displayNameFrom(parts)).toBe(expected);
  });

  it('cuts long names without splitting a character', () => {
    const long = displayNameFrom({ ...none, firstName: '🎬'.repeat(100) });
    expect([...long]).toHaveLength(MAX_DISPLAY_NAME_LENGTH);
    expect(long.endsWith('🎬')).toBe(true);
  });
});
