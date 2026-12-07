import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashSecretToken, newSecretToken } from './secret-tokens.js';

describe('secret tokens', () => {
  it('makes a fresh 256-bit token, safe in a URL, and stores only its SHA-256', () => {
    const first = newSecretToken();
    const second = newSecretToken();

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(first.token, 'base64url')).toHaveLength(32);
    expect(first.hash).toBe(createHash('sha256').update(first.token).digest('hex'));
    expect(hashSecretToken(first.token)).toBe(first.hash);
    expect(second.token).not.toBe(first.token);
    expect(second.hash).not.toBe(first.hash);
  });
});
