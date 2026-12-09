import { Conflict } from './errors.js';

/**
 * Referral codes (#14): 8 characters from an alphabet without look-alikes (no 0, 1, I, L, O or
 * U), so a code read aloud or copied by hand still works. 30^8 is about 6.6 × 10^11 codes.
 */
export const REF_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REF_CODE_LENGTH = 8;

const REF_CODE = new RegExp(`^[${REF_CODE_ALPHABET}]{${REF_CODE_LENGTH}}$`);

/** A code as people may type it: any case, with spaces or dashes around or inside it. */
export function normalizeRefCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function isRefCode(value: string): boolean {
  return REF_CODE.test(value);
}

/**
 * The code a `?ref=` carries, or null when there is none or it can't be one. A bad ref is
 * ignored, never an error: the visit or sale it came with still counts, credited to nobody.
 */
export function parseRefCode(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const code = normalizeRefCode(input);
  return isRefCode(code) ? code : null;
}

/** The code whose characters are the alphabet positions given (as many as `REF_CODE_LENGTH`). */
export function refCodeFrom(positions: readonly number[]): string {
  if (positions.length !== REF_CODE_LENGTH) {
    throw new RangeError(`A referral code has ${REF_CODE_LENGTH} characters.`);
  }
  return positions
    .map((position) => {
      const char = REF_CODE_ALPHABET[position];
      if (char === undefined) throw new RangeError(`No referral code character at ${position}.`);
      return char;
    })
    .join('');
}

/** Why a membership ended. */
export type LeaveReason = 'left' | 'removed' | 'account_deleted';

/**
 * A project always has an owner. Call it with how many owners a change would leave, under the
 * project's row lock, so two owners stepping down at once cannot both pass.
 *
 * @throws Conflict `last_owner` when none would be left
 */
export function assertOwnerRemains(ownersAfter: number): void {
  if (ownersAfter < 1) {
    throw new Conflict('last_owner', 'A project needs an owner. Make someone else an owner first.');
  }
}
