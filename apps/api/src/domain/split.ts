import { type FieldError, Validation } from './errors.js';

/** 10,000 basis points = 100%. Splits are always expressed in basis points (see ADR-0002). */
export const TOTAL_BPS = 10_000;

export function isBasisPoints(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= TOTAL_BPS;
}

export interface SplitShare {
  /** Who the share belongs to, usually a membership id. */
  readonly key: string;
  readonly bps: number;
}

/**
 * An immutable split whose shares are valid basis points, have unique keys and add up to
 * exactly 10,000. The order of the shares is kept, and it is the tie-breaker in allocation.
 */
export class Split {
  readonly shares: readonly SplitShare[];

  private constructor(shares: readonly SplitShare[]) {
    this.shares = shares;
  }

  static of(shares: readonly SplitShare[]): Split {
    const errors: FieldError[] = [];
    if (shares.length === 0) {
      errors.push({
        path: 'shares',
        code: 'split_empty',
        message: 'A split needs at least one share.',
      });
    }
    const seen = new Set<string>();
    shares.forEach((share, index) => {
      if (share.key.length === 0) {
        errors.push({
          path: `shares.${index}.key`,
          code: 'share_key_missing',
          message: 'Each share needs a key.',
        });
      } else if (seen.has(share.key)) {
        errors.push({
          path: `shares.${index}.key`,
          code: 'share_repeated',
          message: 'Each key may appear only once.',
        });
      }
      seen.add(share.key);
      if (!isBasisPoints(share.bps)) {
        errors.push({
          path: `shares.${index}.bps`,
          code: 'bps_invalid',
          message: `Must be a whole number of basis points between 0 and ${TOTAL_BPS}.`,
        });
      }
    });
    const total = shares.reduce((sum, share) => sum + share.bps, 0);
    if (errors.length === 0 && total !== TOTAL_BPS) {
      errors.push({
        path: 'shares',
        code: 'split_total',
        message: `Shares add up to ${total} basis points; they must add up to ${TOTAL_BPS}.`,
      });
    }
    if (errors.length > 0) {
      const message = errors.length === 1 ? errors[0]!.message : 'The split is not valid.';
      throw new Validation('invalid_split', message, errors);
    }
    return new Split(shares.map((share) => ({ key: share.key, bps: share.bps })));
  }

  /** Splits everything to one key, for example a single-creator offer. */
  static whole(key: string): Split {
    return Split.of([{ key, bps: TOTAL_BPS }]);
  }

  get keys(): readonly string[] {
    return this.shares.map((share) => share.key);
  }

  bpsFor(key: string): number {
    return this.shares.find((share) => share.key === key)?.bps ?? 0;
  }

  includes(key: string): boolean {
    return this.shares.some((share) => share.key === key);
  }
}
