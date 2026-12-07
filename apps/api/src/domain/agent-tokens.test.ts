import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  agentTokenText,
  base32,
  expiryOf,
  looksLikeAgentToken,
  MAX_TOKEN_DAYS,
  parseNewAgentToken,
  prefixOf,
  shownPrefix,
  TOKEN_SECRET_BYTES,
  tokenStatus,
} from './agent-tokens.js';
import { Validation } from './errors.js';
import { reaches } from './users.js';

const PREFIX = 'abcd2345';
/** Made for each run: no token, real or fake, is ever written down. */
const SECRET = base32(randomBytes(TOKEN_SECRET_BYTES));

function refusal(input: Parameters<typeof parseNewAgentToken>[0]) {
  try {
    parseNewAgentToken(input);
  } catch (error) {
    if (error instanceof Validation && error.code === 'token_invalid') {
      return error.fieldErrors.map(({ path, code }) => `${path}:${code}`);
    }
    throw error;
  }
  throw new Error('expected token_invalid');
}

describe('agent tokens', () => {
  it.each([
    ['', ''],
    ['f', 'my'],
    ['fo', 'mzxq'],
    ['foo', 'mzxw6'],
    ['foob', 'mzxw6yq'],
    ['fooba', 'mzxw6ytb'],
    ['foobar', 'mzxw6ytboi'],
  ])('encodes %j as base32 %j, lowercase and unpadded (RFC 4648)', (text, encoded) => {
    expect(base32(new TextEncoder().encode(text))).toBe(encoded);
  });

  it('encodes every byte value, five bytes to eight characters', () => {
    expect(base32(new Uint8Array([0, 0, 0, 0, 0]))).toBe('aaaaaaaa');
    expect(base32(new Uint8Array([255, 255, 255, 255, 255]))).toBe('77777777');
    expect(base32(new Uint8Array(20).fill(0xa5))).toMatch(/^[a-z2-7]{32}$/);
  });

  it('finds the prefix of a well-formed token only', () => {
    const token = agentTokenText(PREFIX, SECRET);
    expect(token).toBe(`trp_${PREFIX}_${SECRET}`);
    expect(prefixOf(token)).toBe(PREFIX);
    for (const malformed of [
      `trp_${PREFIX}_${SECRET.slice(1)}`,
      `trp_${PREFIX}_${SECRET}a`,
      `trp_${PREFIX.slice(1)}_${SECRET}`,
      `trp_${PREFIX.toUpperCase()}_${SECRET}`,
      `trp_abcd2340_${SECRET}`,
      `trp_${PREFIX}-${SECRET}`,
      `ghp_${PREFIX}_${SECRET}`,
      ` trp_${PREFIX}_${SECRET}`,
      '',
    ]) {
      expect(prefixOf(malformed), malformed).toBeNull();
    }
  });

  it('recognizes what was meant as a token, and shows only its prefix', () => {
    expect(looksLikeAgentToken('trp_whatever')).toBe(true);
    expect(looksLikeAgentToken('eyJhbGciOiJSUzI1NiJ9.e30.sig')).toBe(false);
    expect(shownPrefix({ prefix: PREFIX })).toBe(`trp_${PREFIX}`);
  });

  it('is active until it expires or is revoked; revoked says so even once expired', () => {
    const now = new Date('2026-05-01T10:00:00.000Z');
    const later = new Date('2026-05-01T10:00:00.001Z');
    expect(tokenStatus({ expiresAt: null, revokedAt: null }, now)).toBe('active');
    expect(tokenStatus({ expiresAt: later, revokedAt: null }, now)).toBe('active');
    expect(tokenStatus({ expiresAt: now, revokedAt: null }, now)).toBe('expired');
    expect(tokenStatus({ expiresAt: now, revokedAt: now }, later)).toBe('revoked');
  });

  it('takes a cleaned name and an optional project and lifetime', () => {
    expect(parseNewAgentToken({ name: '  Studio\tMacBook \n' })).toEqual({
      name: 'Studio MacBook',
      projectId: null,
      expiresInDays: null,
    });
    expect(
      parseNewAgentToken({ name: 'Laptop', projectId: 'p-1', expiresInDays: MAX_TOKEN_DAYS }),
    ).toEqual({ name: 'Laptop', projectId: 'p-1', expiresInDays: MAX_TOKEN_DAYS });
    expect(parseNewAgentToken({ name: '🎬'.repeat(60), expiresInDays: 1 }).expiresInDays).toBe(1);
  });

  it('refuses a missing or long name and a lifetime out of range, all at once', () => {
    expect(refusal({ name: ' ​ ' })).toEqual(['name:name_required']);
    expect(refusal({ name: '🎬'.repeat(61) })).toEqual(['name:name_too_long']);
    for (const days of [0, -1, 1.5, MAX_TOKEN_DAYS + 1, Number.NaN]) {
      expect(refusal({ name: 'Laptop', expiresInDays: days })).toEqual([
        'expiresInDays:expiry_out_of_range',
      ]);
    }
    expect(refusal({ name: '', expiresInDays: 0 })).toEqual([
      'name:name_required',
      'expiresInDays:expiry_out_of_range',
    ]);
  });

  it('expires the given number of days after it was made, or never', () => {
    const made = new Date('2026-05-01T10:00:00.000Z');
    expect(expiryOf(made, 30)).toEqual(new Date('2026-05-31T10:00:00.000Z'));
    expect(expiryOf(made, null)).toBeNull();
  });

  it('lets an actor limited to a project reach that project only', () => {
    expect(reaches({ userId: 'u', via: 'web' }, 'p-1')).toBe(true);
    expect(reaches({ userId: 'u', via: 'claude_code' }, 'p-1')).toBe(true);
    expect(reaches({ userId: 'u', via: 'claude_code', projectId: 'p-1' }, 'p-1')).toBe(true);
    expect(reaches({ userId: 'u', via: 'claude_code', projectId: 'p-1' }, 'p-2')).toBe(false);
  });
});
