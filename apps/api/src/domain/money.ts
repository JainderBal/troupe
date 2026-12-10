import { Validation } from './errors.js';

/**
 * Currencies Troupe accepts. All of them have two decimal places, so an amount is always an
 * integer number of cents. Zero-decimal currencies (JPY, KRW, ...) are not supported in v1
 * (see ADR-0002). Codes are lowercase, like Stripe's.
 */
export const SUPPORTED_CURRENCIES = ['usd', 'cad', 'eur', 'gbp', 'aud'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export interface Money {
  /** Integer number of cents. Negative amounts represent money going back (refunds). */
  readonly amountCents: number;
  readonly currency: Currency;
}

/**
 * The largest absolute amount Troupe handles: 10 billion units. Keeping amounts far below
 * `Number.MAX_SAFE_INTEGER` means `amount × 10,000 basis points` is still exact in allocation.
 */
export const MAX_ABS_CENTS = 1_000_000_000_000;

export function isCurrency(value: string): value is Currency {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

export function parseCurrency(value: string): Currency {
  const normalized = value.trim().toLowerCase();
  if (!isCurrency(normalized)) {
    throw new Validation('unsupported_currency', `Currency "${value}" is not supported.`, [
      { path: 'currency', message: `Use one of: ${SUPPORTED_CURRENCIES.join(', ')}.` },
    ]);
  }
  return normalized;
}

/** An amount as people read it, such as `$25.00`, `CA$1,250.00` or `€9.50`. */
export function formatMoney(amountCents: number, currency: Currency): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(amountCents / 100);
}

export function assertCents(amountCents: number, path = 'amountCents'): void {
  if (!Number.isInteger(amountCents) || Math.abs(amountCents) > MAX_ABS_CENTS) {
    throw new Validation(
      'invalid_amount',
      'Amounts must be whole cents within the allowed range.',
      [{ path, message: `Must be an integer between -${MAX_ABS_CENTS} and ${MAX_ABS_CENTS}.` }],
    );
  }
}

export function money(amountCents: number, currency: Currency): Money {
  assertCents(amountCents);
  return { amountCents, currency };
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Validation(
      'currency_mismatch',
      `Cannot combine ${a.currency.toUpperCase()} with ${b.currency.toUpperCase()}.`,
    );
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountCents + b.amountCents, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountCents - b.amountCents, a.currency);
}

export function negateMoney(a: Money): Money {
  return money(a.amountCents === 0 ? 0 : -a.amountCents, a.currency);
}

export function sumMoney(currency: Currency, items: readonly Money[]): Money {
  return items.reduce((total, item) => addMoney(total, item), money(0, currency));
}

export function isZeroMoney(a: Money): boolean {
  return a.amountCents === 0;
}
