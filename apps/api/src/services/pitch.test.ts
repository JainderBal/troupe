import { describe, expect, it } from 'vitest';
import { newPageToken, pitchFingerprint } from './pitch.js';

describe('newPageToken', () => {
  it('is 128 random bits in base64url: 22 characters, safe in a link', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newPageToken()));
    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(16);
    }
  });
});

describe('pitchFingerprint', () => {
  // Worked out with `shasum -a 256` and Python's hashlib, not with this code.
  it.each([
    [
      {
        description: 'Two channels, one film.',
        plan: 'Week one: scripts.',
        pitchVideoUrl: 'https://example.com/pitch',
      },
      'c8b4dea0d6173a6b2293549516c8f584e73f43f9fccc0cde40a847ffb59d7e16',
    ],
    [
      { description: 'Deux chaînes, un film 🎬', plan: null, pitchVideoUrl: null },
      '3a59aedc8debec092b1afe2014486c06cf94c4ad6bdb7abbb727bcad11016a6f',
    ],
  ])('hashes %j as UTF-8 JSON', (pitch, sha256) => {
    expect(pitchFingerprint(pitch)).toBe(sha256);
  });
});
