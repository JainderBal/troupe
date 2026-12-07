import { describe, expect, it } from 'vitest';
import { formatUuidV7, UuidV7Generator, uuidV7Timestamp } from './uuid-v7.js';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('UUIDv7', () => {
  it('formats the version, variant and timestamp per RFC 9562', () => {
    const id = formatUuidV7(0x017f22e279b0, 0n);
    expect(id).toBe('017f22e2-79b0-7000-8000-000000000000');
    expect(uuidV7Timestamp(id)).toBe(0x017f22e279b0);
  });

  it('generates valid ids that carry the current time', () => {
    const generator = new UuidV7Generator(() => 1_767_225_600_000);
    const id = generator.next();
    expect(id).toMatch(UUID_V7);
    expect(uuidV7Timestamp(id)).toBe(1_767_225_600_000);
  });

  it('stays sorted and unique within the same millisecond', () => {
    const generator = new UuidV7Generator(() => 1_767_225_600_000);
    const ids = Array.from({ length: 1000 }, () => generator.next());
    expect(new Set(ids).size).toBe(1000);
    expect([...ids].sort()).toEqual(ids);
  });

  it('stays sorted when the clock steps backwards', () => {
    let now = 2_000_000_000_000;
    const generator = new UuidV7Generator(() => now);
    const first = generator.next();
    now -= 5_000;
    const second = generator.next();
    expect(second > first).toBe(true);
    expect(uuidV7Timestamp(second)).toBe(2_000_000_000_000);
  });

  it('uses real time by default', () => {
    const before = Date.now();
    const id = new UuidV7Generator().next();
    expect(uuidV7Timestamp(id)).toBeGreaterThanOrEqual(before);
    expect(id).toMatch(UUID_V7);
  });
});
