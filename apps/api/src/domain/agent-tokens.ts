import { type FieldError, Validation } from './errors.js';
import { cleanLine, textLength } from './text.js';

/**
 * Agent tokens (#26): how a creator's own Claude Code reaches Troupe, through MCP (#27). A token
 * is `trp_<prefix>_<secret>`. The prefix finds it and is shown afterwards to tell tokens apart;
 * the whole token is shown once, when it is made, and only a keyed hash of it is kept.
 */
export interface AgentToken {
  readonly id: string;
  readonly userId: string;
  /** What its person calls it, such as the computer it is for. */
  readonly name: string;
  /** The one project it reaches; null for every project its person is in. */
  readonly projectId: string | null;
  /** The 8 characters after `trp_`, unique. */
  readonly prefix: string;
  /** HMAC-SHA256 of the whole token, keyed with the server's pepper, in hex. */
  readonly secretHash: string;
  readonly createdAt: Date;
  /** Null for a token that does not expire. */
  readonly expiresAt: Date | null;
  /** When it was last used, to the minute. */
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
}

export type AgentTokenStatus = 'active' | 'expired' | 'revoked';

/** What every token starts with, so people and secret scanners can recognize one. */
export const AGENT_TOKEN_PREFIX = 'trp_';

/**
 * Lowercase base32 (RFC 4648): letters and the digits 2 to 7, so a token has no `0`/`o` or `1`/`l`
 * to mistake, and nothing that stops a double-click from selecting it whole.
 */
export const TOKEN_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
/** Random bytes in a token's prefix (8 characters) and in its secret (32 characters, 160 bits). */
export const TOKEN_PREFIX_BYTES = 5;
export const TOKEN_SECRET_BYTES = 20;

const TOKEN_SHAPE = /^trp_([a-z2-7]{8})_[a-z2-7]{32}$/;

/** Tokens one person may have that are neither revoked nor expired. */
export const MAX_AGENT_TOKENS = 20;
export const MAX_TOKEN_NAME_LENGTH = 60;
export const MAX_TOKEN_DAYS = 365;
/** Revoked and expired tokens are deleted this long after, by maintenance. */
export const ENDED_TOKEN_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** `lastUsedAt` moves at most this often, so a busy agent does not write on every call. */
export const LAST_USED_PRECISION_MS = 60_000;

/** Bytes as lowercase base32, without padding: 5 bytes make 8 characters. */
export function base32(bytes: Uint8Array): string {
  let value = 0;
  let bits = 0;
  let encoded = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      encoded += TOKEN_ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) encoded += TOKEN_ALPHABET.charAt((value << (5 - bits)) & 31);
  return encoded;
}

/** A token's text, from its prefix and secret. */
export function agentTokenText(prefix: string, secret: string): string {
  return `${AGENT_TOKEN_PREFIX}${prefix}_${secret}`;
}

/** The prefix of a well-formed token, which finds it; null for anything else. */
export function prefixOf(token: string): string | null {
  return TOKEN_SHAPE.exec(token)?.[1] ?? null;
}

/** Whether a credential was meant as an agent token, well-formed or not. */
export function looksLikeAgentToken(credential: string): boolean {
  return credential.startsWith(AGENT_TOKEN_PREFIX);
}

/** How a token is shown once made: its scheme and prefix, never its secret. */
export function shownPrefix(token: Pick<AgentToken, 'prefix'>): string {
  return `${AGENT_TOKEN_PREFIX}${token.prefix}`;
}

export function tokenStatus(
  token: Pick<AgentToken, 'expiresAt' | 'revokedAt'>,
  now: Date,
): AgentTokenStatus {
  if (token.revokedAt !== null) return 'revoked';
  if (token.expiresAt !== null && token.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'active';
}

export interface NewAgentTokenInput {
  readonly name: string;
  readonly projectId?: string | null;
  readonly expiresInDays?: number | null;
}

export interface NewAgentToken {
  readonly name: string;
  readonly projectId: string | null;
  readonly expiresInDays: number | null;
}

/**
 * Checks a new token's name and lifetime. The project, if any, is checked against the person's
 * memberships by the service.
 *
 * @throws Validation `token_invalid`, with a field error for each problem
 */
export function parseNewAgentToken(input: NewAgentTokenInput): NewAgentToken {
  const fieldErrors: FieldError[] = [];
  const name = cleanLine(input.name);
  if (name === '') {
    fieldErrors.push({
      path: 'name',
      code: 'name_required',
      message: 'Name the token, for example after the computer it is for.',
    });
  } else if (textLength(name) > MAX_TOKEN_NAME_LENGTH) {
    fieldErrors.push({
      path: 'name',
      code: 'name_too_long',
      message: `Use at most ${MAX_TOKEN_NAME_LENGTH} characters.`,
    });
  }
  const days = input.expiresInDays ?? null;
  if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= MAX_TOKEN_DAYS)) {
    fieldErrors.push({
      path: 'expiresInDays',
      code: 'expiry_out_of_range',
      message: `Choose 1 to ${MAX_TOKEN_DAYS} days, or leave it out for a token that does not expire.`,
    });
  }
  if (fieldErrors.length > 0) {
    throw new Validation('token_invalid', 'The token cannot be made like this.', fieldErrors);
  }
  return { name, projectId: input.projectId ?? null, expiresInDays: days };
}

/** When a token made at `createdAt` for `days` stops working; null for one that does not. */
export function expiryOf(createdAt: Date, days: number | null): Date | null {
  return days === null ? null : new Date(createdAt.getTime() + days * 24 * 60 * 60_000);
}
