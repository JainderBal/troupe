import { describe, expect, it } from 'vitest';
import { newVisitSalt, visitorKey } from './visitors.js';

const SALT = 'a'.repeat(43);
const PROJECT = '00000000-0000-7000-8000-0000000000aa';

describe('newVisitSalt', () => {
  it('is 256 random bits in base64url', () => {
    const salts = new Set(Array.from({ length: 50 }, () => newVisitSalt()));
    expect(salts.size).toBe(50);
    for (const salt of salts) {
      expect(salt).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(salt, 'base64url')).toHaveLength(32);
    }
  });
});

describe('visitorKey', () => {
  // Worked out with Python's hmac and json modules, not with this code.
  it.each([
    [
      { projectId: PROJECT, address: '203.0.113.7', userAgent: 'Mozilla/5.0 (Macintosh)' },
      '95fc639a6a538c5fbd094798386b03f4123e7914fb5a71940bbc87eb8a883a78',
    ],
    [
      { projectId: PROJECT, address: '2001:db8::1', userAgent: 'Agent “quoted” é' },
      '2ac5b8a30eea1edc88cd43bb1d89f2232b5c918f48b1fefd869133fbbacab67f',
    ],
  ])('is the HMAC-SHA256 of %j as UTF-8 JSON, under the salt', (traits, hex) => {
    expect(visitorKey(SALT, traits)).toBe(hex);
  });

  it('changes with the salt, the page, the address and the browser', () => {
    const traits = { projectId: PROJECT, address: '203.0.113.7', userAgent: 'Firefox' };
    const keys = new Set([
      visitorKey(SALT, traits),
      visitorKey('b'.repeat(43), traits),
      visitorKey(SALT, { ...traits, projectId: '00000000-0000-7000-8000-0000000000bb' }),
      visitorKey(SALT, { ...traits, address: '203.0.113.8' }),
      visitorKey(SALT, { ...traits, userAgent: 'Safari' }),
      // Moving text from one field to the next is another visitor too.
      visitorKey(SALT, { ...traits, address: '203.0.113.7Firefox', userAgent: '' }),
    ]);
    expect(keys.size).toBe(6);
  });
});
