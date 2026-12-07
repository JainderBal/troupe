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
