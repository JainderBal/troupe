import type {
  IdempotencyClaim,
  IdempotencyClaimRef,
  IdempotencyClaimRequest,
  IdempotencyStore,
  StoredResponse,
} from '../ports/idempotency.js';

interface Entry {
  readonly fingerprint: string;
  claimId: string;
  lockedUntilMs: number;
  expiresAtMs: number;
  response: StoredResponse | null;
}

function copy(response: StoredResponse): StoredResponse {
  return { status: response.status, headers: { ...response.headers }, body: response.body };
}

/**
 * Single-process idempotency keys. Each call finishes without awaiting anything, so concurrent
 * requests in this process see one claim. Good for development and tests, not for several
 * instances.
 */
export class MemoryIdempotencyStore implements IdempotencyStore {
  readonly #entries = new Map<string, Entry>();

  claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaim> {
    const id = entryId(request);
    const now = request.now.getTime();
    const entry = this.#entries.get(id);

    if (!entry || entry.expiresAtMs <= now) {
      this.#entries.set(id, {
        fingerprint: request.fingerprint,
        claimId: request.claimId,
        lockedUntilMs: request.lockedUntil.getTime(),
        expiresAtMs: request.expiresAt.getTime(),
        response: null,
      });
      return Promise.resolve({ outcome: 'claimed' });
    }
    if (entry.fingerprint !== request.fingerprint) return Promise.resolve({ outcome: 'mismatch' });
    if (entry.response) {
      return Promise.resolve({ outcome: 'completed', response: copy(entry.response) });
    }
    if (entry.lockedUntilMs > now) return Promise.resolve({ outcome: 'in_progress' });

    // The holder stopped without completing or releasing (a crash): this request takes over.
    entry.claimId = request.claimId;
    entry.lockedUntilMs = request.lockedUntil.getTime();
    entry.expiresAtMs = request.expiresAt.getTime();
    return Promise.resolve({ outcome: 'claimed' });
  }

  complete(claim: IdempotencyClaimRef, response: StoredResponse): Promise<boolean> {
    const entry = this.#held(claim);
    if (!entry) return Promise.resolve(false);
    entry.response = copy(response);
    return Promise.resolve(true);
  }

  release(claim: IdempotencyClaimRef): Promise<void> {
    if (this.#held(claim)) this.#entries.delete(entryId(claim));
    return Promise.resolve();
  }

  purgeExpired(now: Date): Promise<number> {
    let purged = 0;
    for (const [id, entry] of this.#entries) {
      if (entry.expiresAtMs <= now.getTime()) {
        this.#entries.delete(id);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  /** The entry while `claim` still holds it and it has no response yet. */
  #held(claim: IdempotencyClaimRef): Entry | undefined {
    const entry = this.#entries.get(entryId(claim));
    return entry?.claimId === claim.claimId && entry.response === null ? entry : undefined;
  }
}

function entryId(ref: { readonly scope: string; readonly key: string }): string {
  return JSON.stringify([ref.scope, ref.key]);
}
