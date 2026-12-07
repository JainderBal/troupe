import { describe, expect, it } from 'vitest';
import { uuidFromKey } from './job-queue.js';

describe('uuidFromKey', () => {
  it('maps a queue and key to the same version-5-layout UUID every time', () => {
    const id = uuidFromKey('brief.daily', 'brief:p1:2026-02-01');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidFromKey('brief.daily', 'brief:p1:2026-02-01')).toBe(id);
  });

  it('gives different ids to different keys and to the same key in another queue', () => {
    const ids = new Set([
      uuidFromKey('brief.daily', 'a'),
      uuidFromKey('brief.daily', 'b'),
      uuidFromKey('email.send', 'a'),
      uuidFromKey('brief.daily\na', ''),
    ]);
    expect(ids.size).toBe(4);
  });
});
