import { createHash, randomBytes } from 'node:crypto';

/**
 * Bearer secrets sent to people (invitation links, #15; agent tokens, #26): 32 random bytes,
 * base64url. Only the SHA-256 is stored, so a database leak reveals no usable token; a token of
 * this length needs no salt or slow hash.
 */
export interface SecretToken {
  readonly token: string;
  readonly hash: string;
}

export function newSecretToken(): SecretToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashSecretToken(token) };
}

export function hashSecretToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
