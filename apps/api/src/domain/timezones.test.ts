import { describe, expect, it } from 'vitest';
import { addDays, canonicalTimezone, localTime, secondsToMidnight } from './timezones.js';

describe('localTime', () => {
  it('reads the wall clock in the time zone, on its side of midnight', () => {
    const at = new Date('2026-02-01T06:30:15.000Z');
    expect(localTime(at, 'UTC')).toEqual({ day: '2026-02-01', hour: 6, minute: 30, second: 15 });
    expect(localTime(at, 'America/Los_Angeles')).toEqual({
      day: '2026-01-31',
      hour: 22,
      minute: 30,
      second: 15,
    });
    expect(localTime(at, 'Asia/Kolkata')).toEqual({
      day: '2026-02-01',
      hour: 12,
      minute: 0,
      second: 15,
    });
  });

  it('follows daylight saving time', () => {
    // London moves its clocks forward on 29 March 2026.
    expect(localTime(new Date('2026-03-28T08:00:00.000Z'), 'Europe/London').hour).toBe(8);
    expect(localTime(new Date('2026-03-30T08:00:00.000Z'), 'Europe/London').hour).toBe(9);
  });

  it('writes midnight as hour 0', () => {
    expect(localTime(new Date('2026-02-01T00:00:00.000Z'), 'UTC').hour).toBe(0);
  });
});

describe('addDays', () => {
  it('counts calendar days, across months, years and leap days', () => {
    expect(addDays('2026-02-01', 2)).toBe('2026-02-03');
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('secondsToMidnight', () => {
  it('counts what is left of the day', () => {
    expect(secondsToMidnight({ day: '2026-02-01', hour: 23, minute: 59, second: 30 })).toBe(30);
    expect(secondsToMidnight({ day: '2026-02-01', hour: 0, minute: 0, second: 0 })).toBe(86_400);
  });
});

describe('canonicalTimezone', () => {
  it('spells a zone the way the runtime does, and refuses offsets', () => {
    expect(canonicalTimezone('europe/london')).toBe('Europe/London');
    expect(canonicalTimezone('+02:00')).toBeNull();
  });
});
