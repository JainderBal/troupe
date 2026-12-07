/** New referral codes (`domain/memberships.ts`). Production draws them at random. */
export interface RefCodeGenerator {
  next(): string;
}
