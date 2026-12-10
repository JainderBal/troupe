import type { AgentToken } from '../domain/agent-tokens.js';

/**
 * Agent tokens (#26), kept by their hash only. The token service finds one by its prefix when an
 * agent calls, and its person lists and revokes theirs.
 */
export interface AgentTokenRepository {
  /** Adds a token. Returns false, and adds nothing, when its prefix is taken. */
  insert(token: AgentToken): Promise<boolean>;
  /** The token with this prefix, revoked or expired included. */
  getByPrefix(prefix: string): Promise<AgentToken | null>;
  /** One of the person's tokens, revoked or expired included; null for anyone else's. */
  get(userId: string, id: string): Promise<AgentToken | null>;
  /** The person's tokens that are not revoked, expired ones included: newest first. */
  listForUser(userId: string): Promise<AgentToken[]>;
  /** How many of the person's tokens are neither revoked nor expired at `now`. */
  countActive(userId: string, now: Date): Promise<number>;
  /** Revokes one of the person's tokens at `at`. Returns false when it was revoked already. */
  revoke(userId: string, id: string, at: Date): Promise<boolean>;
  /** Revokes the person's tokens limited to the project, and returns them. */
  revokeForProject(projectId: string, userId: string, at: Date): Promise<AgentToken[]>;
  /** Deletes every token of the person. Returns how many there were. */
  deleteForUser(userId: string): Promise<number>;
  /** Records that the token was used at `at`, unless a use since `since` was recorded already. */
  touch(id: string, at: Date, since: Date): Promise<void>;
  /**
   * Records the token's first use at `at`. Returns false, and records nothing, when a use was
   * recorded already, so only one caller learns it was the first (#57). In the unit of work that
   * records the event saying so.
   */
  markFirstUse(id: string, at: Date): Promise<boolean>;
  /** Deletes tokens revoked, or expired, before `before`. Returns how many. */
  purgeEndedBefore(before: Date): Promise<number>;
}
