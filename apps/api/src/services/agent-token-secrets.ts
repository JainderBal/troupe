import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  agentTokenText,
  base32,
  TOKEN_PREFIX_BYTES,
  TOKEN_SECRET_BYTES,
} from '../domain/agent-tokens.js';

/** The shortest pepper accepted: 32 characters, such as `openssl rand -base64 32` prints. */
export const MIN_PEPPER_LENGTH = 32;

/**
 * Makes agent tokens (#26) and recognizes them. A token is kept only as an HMAC-SHA256 keyed with
 * the server's pepper (`AGENT_TOKEN_PEPPER`), which lives in the environment, never the database:
 * a copy of the database can neither use a token nor confirm one found somewhere else.
 */
export class AgentTokenSecrets {
  readonly #pepper: Buffer;

  constructor(pepper: string) {
    if (pepper.length < MIN_PEPPER_LENGTH) {
      throw new Error(`The agent token pepper needs at least ${MIN_PEPPER_LENGTH} characters.`);
    }
    this.#pepper = Buffer.from(pepper, 'utf8');
  }

  /** A new token: 40 random bits of prefix to find it by, and 160 of secret. */
  generate(): { readonly token: string; readonly prefix: string } {
    const prefix = base32(randomBytes(TOKEN_PREFIX_BYTES));
    return { prefix, token: agentTokenText(prefix, base32(randomBytes(TOKEN_SECRET_BYTES))) };
  }

  /** What is stored of a token: its keyed hash, in hex. */
  hash(token: string): string {
    return this.#mac(token).toString('hex');
  }

  /** Whether the token is the one this hash was made from, compared in constant time. */
  matches(token: string, hash: string): boolean {
    const expected = Buffer.from(hash, 'hex');
    const given = this.#mac(token);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  #mac(token: string): Buffer {
    return createHmac('sha256', this.#pepper).update(token, 'utf8').digest();
  }
}
