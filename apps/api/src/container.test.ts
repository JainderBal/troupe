import { describe, expect, it } from 'vitest';
import { createContainer } from './container.js';
import { FixedClock } from './testing/fixed-clock.js';
import { SequentialIds } from './testing/sequential-ids.js';

describe('createContainer', () => {
  it('wires the system clock and UUIDv7 ids by default', () => {
    const container = createContainer();
    expect(Math.abs(container.clock.now().getTime() - Date.now())).toBeLessThan(1000);
    expect(container.ids.next()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('accepts test doubles', () => {
    const clock = new FixedClock('2026-03-01T09:00:00.000Z');
    const container = createContainer({ clock, ids: new SequentialIds() });
    expect(container.clock.now().toISOString()).toBe('2026-03-01T09:00:00.000Z');
    clock.advance({ days: 1, hours: 2, minutes: 3, seconds: 4, ms: 5 });
    expect(container.clock.now().toISOString()).toBe('2026-03-02T11:03:04.005Z');
    clock.set('2027-01-01T00:00:00.000Z');
    expect(container.clock.now().getUTCFullYear()).toBe(2027);
    expect(container.ids.next()).toBe('00000000-0000-7000-8000-000000000001');
    expect(container.ids.next()).toBe('00000000-0000-7000-8000-000000000002');
  });
});
