/** Time zones: creators and projects keep an IANA name, and times are shown in it. */

const TIMEZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/**
 * The canonical spelling of an IANA time zone (`america/new_york` becomes `America/New_York`,
 * and the runtime may resolve a legacy alias to its zone), or null for anything else, including
 * UTC offsets such as `+02:00`.
 */
export function canonicalTimezone(input: string): string | null {
  const name = input.trim();
  if (name.length > 64 || !TIMEZONE_NAME.test(name)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** The wall clock somewhere at one moment: its date (`YYYY-MM-DD`) and time of day. */
export interface LocalTime {
  readonly day: string;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** What the clock on the wall reads in `timezone` (an IANA name) at `at`. */
export function localTime(at: Date, timezone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((found) => found.type === type)?.value ?? '';
  return {
    day: `${part('year')}-${part('month')}-${part('day')}`,
    hour: Number(part('hour')),
    minute: Number(part('minute')),
    second: Number(part('second')),
  };
}

/** The date `days` after `day` (both `YYYY-MM-DD`); a negative count goes back. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Seconds from a local time to the next midnight there, as clocks read: a guide, not exact. */
export function secondsToMidnight(time: LocalTime): number {
  return 24 * 3_600 - (time.hour * 3_600 + time.minute * 60 + time.second);
}
