import { describe, expect, it } from 'vitest';
import { normalizeEmailAddress } from './email.js';
import { Validation } from './errors.js';

describe('normalizeEmailAddress', () => {
  it('trims and lowercases an address', () => {
    expect(normalizeEmailAddress('  Ada.Lovelace@Example.COM ')).toBe('ada.lovelace@example.com');
    expect(normalizeEmailAddress('a+tag@sub.example.co')).toBe('a+tag@sub.example.co');
  });

  it.each(['', 'ada', 'ada@', '@example.com', 'ada@example', 'ada@example.', 'a b@example.com'])(
    'refuses %j',
    (address) => {
      expect(() => normalizeEmailAddress(address)).toThrow(Validation);
    },
  );

  it('refuses an address longer than SMTP allows', () => {
    expect(() => normalizeEmailAddress(`${'a'.repeat(250)}@example.com`)).toThrow(
      'That is not an email address.',
    );
  });
});
