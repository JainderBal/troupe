import { Validation } from './errors.js';
import { MAX_ABS_CENTS } from './money.js';
import { type Split, TOTAL_BPS } from './split.js';

export interface AllocatedShare {
  readonly key: string;
  readonly bps: number;
  readonly amountCents: number;
}

/**
 * Splits `amountCents` between the shares of `split` using the largest remainder method:
 *
 * 1. every share gets the whole cents of its exact portion (`amount × bps / 10,000`, rounded down)
 * 2. the cents left over go, one each, to the shares with the largest remainders; ties go to the
 *    share that comes first in the split
 *
 * Guarantees: the result has one entry per share in the split's order; the amounts add up to
 * exactly `amountCents`; each amount is within one cent of its exact portion; a 0 bps share gets
 * 0; the result is deterministic. A negative amount (a refund) is allocated as the mirror image of
 * the positive amount, so a full refund cancels the original allocation cent for cent.
 *
 * This is Troupe's allocation function: revenue splits, refunds and shared costs all use it, and
 * `allocateWeighted` applies the same method to parts that aren't basis points.
 */
export function allocate(amountCents: number, split: Split): AllocatedShare[] {
  if (!Number.isInteger(amountCents) || Math.abs(amountCents) > MAX_ABS_CENTS) {
    throw new Validation(
      'invalid_amount',
      'Only whole cents within the allowed range can be split.',
    );
  }
  if (amountCents < 0) {
    return allocate(-amountCents, split).map((share) => ({
      ...share,
      amountCents: share.amountCents === 0 ? 0 : -share.amountCents,
    }));
  }

  const portions = split.shares.map((share, index) => {
    const exact = amountCents * share.bps; // exact integer: amount ≤ 1e12, bps ≤ 1e4
    return {
      index,
      key: share.key,
      bps: share.bps,
      floor: Math.floor(exact / TOTAL_BPS),
      remainder: exact % TOTAL_BPS,
    };
  });

  let leftover = amountCents - portions.reduce((sum, portion) => sum + portion.floor, 0);
  const extra = new Set<number>();
  const byRemainder = [...portions].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const portion of byRemainder) {
    if (leftover === 0) break;
    extra.add(portion.index);
    leftover -= 1;
  }

  return portions.map((portion) => ({
    key: portion.key,
    bps: portion.bps,
    amountCents: portion.floor + (extra.has(portion.index) ? 1 : 0),
  }));
}

/** A key and its weight: a whole number, as large as it needs to be. */
export interface Weight {
  readonly key: string;
  readonly weight: bigint;
}

export interface WeightedAmount {
  readonly key: string;
  readonly amountCents: number;
}

/**
 * Splits `amountCents` in proportion to whole-number weights (#40), by the same largest remainder
 * method as `allocate`, for parts that aren't basis points: amounts owed, or pay earned by
 * approved work. Each key gets the whole cents of its exact portion, and the cents left over go,
 * one each, to the largest remainders, ties to the key that comes first.
 *
 * Guarantees: one entry per weight, in order; the amounts add up to exactly `amountCents`; each
 * is within one cent of its exact portion; a zero weight gets 0; the result is deterministic.
 *
 * @throws Validation `invalid_amount` for an amount that isn't whole cents from 0 within range
 * @throws Validation `invalid_weights` for a negative weight, or none above zero with cents to
 *   split
 */
export function allocateWeighted(
  amountCents: number,
  weights: readonly Weight[],
): WeightedAmount[] {
  if (!Number.isInteger(amountCents) || amountCents < 0 || amountCents > MAX_ABS_CENTS) {
    throw new Validation('invalid_amount', 'Only whole cents from 0 within range can be split.');
  }
  const total = weights.reduce((sum, { weight }) => sum + weight, 0n);
  if (weights.some(({ weight }) => weight < 0n) || (total === 0n && amountCents > 0)) {
    throw new Validation('invalid_weights', 'Weights are whole numbers, at least one above zero.');
  }
  if (amountCents === 0) return weights.map(({ key }) => ({ key, amountCents: 0 }));
  const amount = BigInt(amountCents);
  const portions = weights.map(({ key, weight }, index) => ({
    index,
    key,
    floor: Number((amount * weight) / total),
    remainder: (amount * weight) % total,
  }));
  let leftover = amountCents - portions.reduce((sum, { floor }) => sum + floor, 0);
  const extra = new Set<number>();
  const byRemainder = [...portions].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const portion of byRemainder) {
    if (leftover === 0) break;
    extra.add(portion.index);
    leftover -= 1;
  }
  return portions.map(({ index, key, floor }) => ({
    key,
    amountCents: floor + (extra.has(index) ? 1 : 0),
  }));
}
