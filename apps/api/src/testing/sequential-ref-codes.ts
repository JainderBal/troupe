import { REF_CODE_ALPHABET, REF_CODE_LENGTH, refCodeFrom } from '../domain/memberships.js';
import type { RefCodeGenerator } from '../ports/ref-codes.js';

/** Predictable referral codes for tests: 22222223, 22222224, ... */
export class SequentialRefCodes implements RefCodeGenerator {
  private counter = 0;

  next(): string {
    this.counter += 1;
    const positions: number[] = [];
    let rest = this.counter;
    for (let index = 0; index < REF_CODE_LENGTH; index += 1) {
      positions.unshift(rest % REF_CODE_ALPHABET.length);
      rest = Math.floor(rest / REF_CODE_ALPHABET.length);
    }
    return refCodeFrom(positions);
  }
}
