import { randomInt } from 'node:crypto';
import { REF_CODE_ALPHABET, REF_CODE_LENGTH, refCodeFrom } from '../domain/memberships.js';
import type { RefCodeGenerator } from '../ports/ref-codes.js';

/** Referral codes from the system's cryptographic random source: hard to guess or enumerate. */
export class RandomRefCodes implements RefCodeGenerator {
  next(): string {
    return refCodeFrom(
      Array.from({ length: REF_CODE_LENGTH }, () => randomInt(REF_CODE_ALPHABET.length)),
    );
  }
}
