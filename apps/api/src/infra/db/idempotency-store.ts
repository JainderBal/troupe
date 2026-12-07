import { and, eq, isNull, lte, or } from 'drizzle-orm';
import type {
  IdempotencyClaim,
  IdempotencyClaimRef,
  IdempotencyClaimRequest,
  IdempotencyStore,
  StoredResponse,
} from '../../ports/idempotency.js';
import type { Database } from './database.js';
import { idempotencyKeys } from './schema/request-safety.js';

/** A claim races only with releases; a few rounds always settle it. */
const CLAIM_ROUNDS = 3;

/**
 * Idempotency keys in Postgres, shared by every instance. It queries through the pool, never the
 * request's unit of work: a key must stay claimed while the request's own transaction rolls back.
 */
export class PostgresIdempotencyStore implements IdempotencyStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaim> {
    for (let round = 1; round <= CLAIM_ROUNDS; round += 1) {
      if (await this.#insertOrTakeOver(request)) return { outcome: 'claimed' };
      const [row] = await this.#db
        .select({ fingerprint: idempotencyKeys.fingerprint, response: idempotencyKeys.response })
        .from(idempotencyKeys)
        .where(this.#matches(request));
      // No row: the holder released it between the two statements. Try again.
      if (row) return classify(row, request.fingerprint);
    }
    return { outcome: 'in_progress' };
  }

  async complete(claim: IdempotencyClaimRef, response: StoredResponse): Promise<boolean> {
    const stored = await this.#db
      .update(idempotencyKeys)
      .set({ response })
      .where(this.#held(claim))
      .returning({ key: idempotencyKeys.key });
    return stored.length > 0;
  }

  async release(claim: IdempotencyClaimRef): Promise<void> {
    await this.#db.delete(idempotencyKeys).where(this.#held(claim));
  }

  async purgeExpired(now: Date): Promise<number> {
    const purged = await this.#db
      .delete(idempotencyKeys)
      .where(lte(idempotencyKeys.expiresAt, now));
    return purged.rowCount ?? 0;
  }

  /**
   * One statement: insert the key, or take over a row that expired, or whose holder stopped
   * without settling it (same request only). Returns whether this claim now holds the key.
   */
  async #insertOrTakeOver(request: IdempotencyClaimRequest): Promise<boolean> {
    const claim = {
      fingerprint: request.fingerprint,
      claimId: request.claimId,
      lockedUntil: request.lockedUntil,
      response: null,
      createdAt: request.now,
      expiresAt: request.expiresAt,
    };
    const claimed = await this.#db
      .insert(idempotencyKeys)
      .values({ scope: request.scope, key: request.key, ...claim })
      .onConflictDoUpdate({
        target: [idempotencyKeys.scope, idempotencyKeys.key],
        set: claim,
        setWhere: or(
          lte(idempotencyKeys.expiresAt, request.now),
          and(
            isNull(idempotencyKeys.response),
            lte(idempotencyKeys.lockedUntil, request.now),
            eq(idempotencyKeys.fingerprint, request.fingerprint),
          ),
        ),
      })
      .returning({ key: idempotencyKeys.key });
    return claimed.length > 0;
  }

  #matches(ref: { readonly scope: string; readonly key: string }) {
    return and(eq(idempotencyKeys.scope, ref.scope), eq(idempotencyKeys.key, ref.key));
  }

  /** The row while `claim` holds it and it has no response yet. */
  #held(claim: IdempotencyClaimRef) {
    return and(
      this.#matches(claim),
      eq(idempotencyKeys.claimId, claim.claimId),
      isNull(idempotencyKeys.response),
    );
  }
}

function classify(
  row: { readonly fingerprint: string; readonly response: StoredResponse | null },
  fingerprint: string,
): IdempotencyClaim {
  if (row.fingerprint !== fingerprint) return { outcome: 'mismatch' };
  if (row.response) return { outcome: 'completed', response: row.response };
  return { outcome: 'in_progress' };
}
