const SYMBOLS: Readonly<Record<string, string>> = {
  usd: 'US$',
  cad: 'CA$',
  eur: '€',
  gbp: '£',
  aud: 'A$',
};

/**
 * An amount in a currency's smallest unit, the way the prototype writes money: CA$600, CA$10.50.
 * Whole amounts drop the cents.
 */
export function money(cents: number, currency: string): string {
  const code = currency.toLowerCase();
  const symbol = SYMBOLS[code] ?? `${code.toUpperCase()} `;
  const whole = cents % 100 === 0;
  const amount = (Math.abs(cents) / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${cents < 0 ? '−' : ''}${symbol}${amount}`;
}

const DAY = 86_400_000;
const named = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
const SHORT = named({ weekday: 'short', month: 'short', day: 'numeric' });
const LONG = named({ weekday: 'long', month: 'long', day: 'numeric' });

/** A calendar day, `YYYY-MM-DD`, as midnight UTC, so it reads as that day wherever the reader is. */
function utcDay(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error(`"${day}" is not a YYYY-MM-DD date.`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** `Sat, Dec 19` */
export function shortDate(day: string): string {
  return SHORT.format(utcDay(day));
}

/** `Saturday, December 19`, with `Today, ` or `Tomorrow, ` in front when it is. */
export function longDate(day: string, today: string): string {
  const at = utcDay(day);
  const base = LONG.format(at);
  const days = Math.round((at - utcDay(today)) / DAY);
  return days === 0 ? `Today, ${base}` : days === 1 ? `Tomorrow, ${base}` : base;
}

/** `1 spot`, `3 spots`. */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

const CLOCK = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const DAY_OF = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** When something happened: `4:05 PM` today, `Dec 9, 4:05 PM` before. */
export function when(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const sameDay = at.toDateString() === now.toDateString();
  return sameDay ? CLOCK.format(at) : `${DAY_OF.format(at)}, ${CLOCK.format(at)}`;
}

/** A calendar date from the API (`2026-12-25`) as "Dec 25, 2026", without moving it across time zones. */
export function day(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
