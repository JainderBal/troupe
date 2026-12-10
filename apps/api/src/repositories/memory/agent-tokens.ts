import type { AgentToolCall } from '../../domain/agent-calls.js';
import type { AgentToken } from '../../domain/agent-tokens.js';
import type { AgentTokenRepository } from '../agent-tokens.js';
import { AGENT_TOOL_CALLS } from './agent-tool-calls.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Newest first; ties by id, highest first, as Postgres orders them. */
function newestFirst(a: AgentToken, b: AgentToken): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

function endedBefore(token: AgentToken, before: Date): boolean {
  return (
    (token.revokedAt !== null && token.revokedAt.getTime() < before.getTime()) ||
    (token.expiresAt !== null && token.expiresAt.getTime() < before.getTime())
  );
}

export class MemoryAgentTokenRepository implements AgentTokenRepository {
  readonly #rows: MemoryTable<AgentToken>;
  /** A token's calls go with it (#27), as the foreign key cascades in Postgres. */
  readonly #calls: MemoryTable<AgentToolCall>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'agent_tokens');
    this.#calls = new MemoryTable(store, AGENT_TOOL_CALLS);
  }

  insert(token: AgentToken): Promise<boolean> {
    if (this.#rows.all().some((row) => row.prefix === token.prefix)) return Promise.resolve(false);
    this.#rows.insert(token);
    return Promise.resolve(true);
  }

  getByPrefix(prefix: string): Promise<AgentToken | null> {
    return Promise.resolve(this.#rows.all().find((row) => row.prefix === prefix) ?? null);
  }

  get(userId: string, id: string): Promise<AgentToken | null> {
    const row = this.#rows.get(id);
    return Promise.resolve(row?.userId === userId ? row : null);
  }

  listForUser(userId: string): Promise<AgentToken[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.userId === userId && row.revokedAt === null)
        .sort(newestFirst),
    );
  }

  countActive(userId: string, now: Date): Promise<number> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.userId === userId &&
            row.revokedAt === null &&
            (row.expiresAt === null || row.expiresAt.getTime() > now.getTime()),
        ).length,
    );
  }

  revoke(userId: string, id: string, at: Date): Promise<boolean> {
    const row = this.#rows.get(id);
    if (row?.userId !== userId || row.revokedAt !== null) return Promise.resolve(false);
    this.#rows.update({ ...row, revokedAt: at });
    return Promise.resolve(true);
  }

  revokeForProject(projectId: string, userId: string, at: Date): Promise<AgentToken[]> {
    const revoked: AgentToken[] = [];
    for (const row of this.#rows.all()) {
      if (row.projectId !== projectId || row.userId !== userId || row.revokedAt !== null) continue;
      const token = { ...row, revokedAt: at };
      this.#rows.update(token);
      revoked.push(token);
    }
    return Promise.resolve(revoked);
  }

  deleteForUser(userId: string): Promise<number> {
    return Promise.resolve(this.#deleteWhere((row) => row.userId === userId));
  }

  touch(id: string, at: Date, since: Date): Promise<void> {
    const row = this.#rows.get(id);
    if (row !== null && (row.lastUsedAt === null || row.lastUsedAt.getTime() < since.getTime())) {
      this.#rows.update({ ...row, lastUsedAt: at });
    }
    return Promise.resolve();
  }

  markFirstUse(id: string, at: Date): Promise<boolean> {
    const row = this.#rows.get(id);
    if (row === null || row.lastUsedAt !== null) return Promise.resolve(false);
    this.#rows.update({ ...row, lastUsedAt: at });
    return Promise.resolve(true);
  }

  purgeEndedBefore(before: Date): Promise<number> {
    return Promise.resolve(this.#deleteWhere((row) => endedBefore(row, before)));
  }

  #deleteWhere(matches: (row: AgentToken) => boolean): number {
    let deleted = 0;
    for (const row of this.#rows.all()) {
      if (matches(row)) {
        for (const call of this.#calls.all()) {
          if (call.tokenId === row.id) this.#calls.delete(call.id);
        }
        this.#rows.delete(row.id);
        deleted += 1;
      }
    }
    return deleted;
  }
}
