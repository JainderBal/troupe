import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import {
  addMoney,
  assertCents,
  isCurrency,
  isZeroMoney,
  MAX_ABS_CENTS,
  money,
  negateMoney,
  parseCurrency,
  subtractMoney,
  sumMoney,
} from './money.js';

describe('currencies', () => {
  it('accepts supported codes in any case and trims them', () => {
    expect(parseCurrency('USD')).toBe('usd');
    expect(parseCurrency(' cad ')).toBe('cad');
    expect(isCurrency('eur')).toBe(true);
  });

  it('rejects unsupported and zero-decimal currencies', () => {
    expect(isCurrency('jpy')).toBe(false);
    expect(() => parseCurrency('jpy')).toThrow(Validation);
    expect(() => parseCurrency('dollars')).toThrow(/not supported/);
  });
});

describe('money', () => {
  it('holds whole cents', () => {
    expect(money(1999, 'usd')).toEqual({ amountCents: 1999, currency: 'usd' });
    expect(money(-500, 'cad')).toEqual({ amountCents: -500, currency: 'cad' });
  });

  it('rejects fractions, NaN and out-of-range amounts', () => {
    expect(() => money(10.5, 'usd')).toThrow(Validation);
    expect(() => money(Number.NaN, 'usd')).toThrow(Validation);
    expect(() => money(MAX_ABS_CENTS + 1, 'usd')).toThrow(Validation);
    expect(() => assertCents(Infinity)).toThrow(Validation);
    expect(() => assertCents(MAX_ABS_CENTS)).not.toThrow();
  });

  it('adds, subtracts and negates within one currency', () => {
    const a = money(1000, 'usd');
    const b = money(250, 'usd');
    expect(addMoney(a, b)).toEqual(money(1250, 'usd'));
    expect(subtractMoney(b, a)).toEqual(money(-750, 'usd'));
    expect(negateMoney(a)).toEqual(money(-1000, 'usd'));
    expect(negateMoney(money(0, 'usd')).amountCents).toBe(0);
    expect(Object.is(negateMoney(money(0, 'usd')).amountCents, -0)).toBe(false);
  });

  it('refuses to mix currencies', () => {
    expect(() => addMoney(money(1, 'usd'), money(1, 'cad'))).toThrow(/Cannot combine USD with CAD/);
    expect(() => subtractMoney(money(1, 'eur'), money(1, 'gbp'))).toThrow(Validation);
  });

  it('sums a list, starting from zero', () => {
    expect(sumMoney('usd', [])).toEqual(money(0, 'usd'));
    expect(sumMoney('usd', [money(1, 'usd'), money(2, 'usd'), money(-1, 'usd')])).toEqual(
      money(2, 'usd'),
    );
    expect(isZeroMoney(sumMoney('aud', []))).toBe(true);
    expect(isZeroMoney(money(1, 'aud'))).toBe(false);
  });
});
