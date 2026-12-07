import { describe, expect, it } from 'vitest';
import { hintPayloads } from './realtime-hub.js';

describe('hintPayloads', () => {
  it('sends nothing for no streams, and each stream once', () => {
    expect(hintPayloads([])).toEqual([]);
    expect(hintPayloads(['project:a', 'user:b', 'project:a'])).toEqual(['project:a,user:b']);
  });

  it('splits many streams into payloads Postgres accepts, losing none', () => {
    const streams = Array.from(
      { length: 500 },
      (_, index) => `user:${String(index).padStart(36, '0')}`,
    );

    const payloads = hintPayloads(streams);
    expect(payloads.length).toBeGreaterThan(1);
    for (const payload of payloads) expect(Buffer.byteLength(payload)).toBeLessThan(8_000);
    expect(payloads.flatMap((payload) => payload.split(','))).toEqual(streams);
  });
});
