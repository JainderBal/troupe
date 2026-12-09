import { createHmac, randomBytes } from 'node:crypto';

/** A new salt for a day's visitor keys (#92): 256 random bits in base64url. */
export function newVisitSalt(): string {
  return randomBytes(32).toString('base64url');
}

/** Who opened a page, as far as telling one visitor from another goes. */
export interface VisitorTraits {
  readonly projectId: string;
  readonly address: string;
  readonly userAgent: string;
}

/**
 * A visitor's key on a page (#92): an HMAC-SHA256, under the day's salt, of the project, their
 * address and their browser, in hex. The same visitor has another key on another page or day, and
 * once the day's salt is deleted, nobody can work out whose a key was.
 */
export function visitorKey(salt: string, traits: VisitorTraits): string {
  return createHmac('sha256', salt)
    .update(JSON.stringify([traits.projectId, traits.address, traits.userAgent]), 'utf8')
    .digest('hex');
}
