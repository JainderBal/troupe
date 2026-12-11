import { describe, expect, it } from 'vitest';
import { longDate, money, shortDate } from './format';

describe('money', () => {
  it('writes amounts the way the prototype does', () => {
    expect(money(60_000, 'cad')).toBe('CA$600');
    expect(money(150_000, 'cad')).toBe('CA$1,500');
    expect(money(1_050, 'cad')).toBe('CA$10.50');
    expect(money(3_500, 'usd')).toBe('US$35');
    expect(money(99, 'eur')).toBe('€0.99');
    expect(money(2_400, 'GBP')).toBe('£24');
    expect(money(-4_000, 'cad')).toBe('−CA$40');
    expect(money(0, 'aud')).toBe('A$0');
    expect(money(1_000, 'chf')).toBe('CHF 10');
  });
});

describe('dates', () => {
  it('writes a short date', () => {
    expect(shortDate('2026-12-19')).toBe('Sat, Dec 19');
    expect(shortDate('2027-02-14')).toBe('Sun, Feb 14');
  });

  it('writes a long date, saying today or tomorrow when it is', () => {
    expect(longDate('2026-12-10', '2026-12-10')).toBe('Today, Thursday, December 10');
    expect(longDate('2026-12-11', '2026-12-10')).toBe('Tomorrow, Friday, December 11');
    expect(longDate('2026-12-19', '2026-12-10')).toBe('Saturday, December 19');
    expect(longDate('2027-01-01', '2026-12-31')).toBe('Tomorrow, Friday, January 1');
  });

  it('refuses something that isn’t a day', () => {
    expect(() => shortDate('Dec 19')).toThrow(/YYYY-MM-DD/);
  });
});
