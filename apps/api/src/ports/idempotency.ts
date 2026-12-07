/** What the first request with a key answered, kept so a retry gets the same answer. */
export interface StoredResponse {
  readonly status: number;
  /** Only headers worth replaying, such as `content-type`, `location` and `etag`. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** Names one claim on a key. Only the claim that holds the key may complete or release it. */
export interface IdempotencyClaimRef {
  /** Whose key it is, for example `user:<id>`. Keys of different callers never meet. */
  readonly scope: string;
  readonly key: string;
  readonly claimId: string;
}

export interface IdempotencyClaimRequest extends IdempotencyClaimRef {
  /** Hash of the method, path, query and body. The same key with another fingerprint is refused. */
  readonly fingerprint: string;
  readonly now: Date;
  /** Until when this claim blocks duplicates. After it, the claim counts as abandoned. */
  readonly lockedUntil: Date;
  /** When the key is forgotten and may be used for a new request. */
  readonly expiresAt: Date;
}

export type IdempotencyClaim =
  /** The key was free, expired or abandoned: run the request, then complete or release. */
  | { readonly outcome: 'claimed' }
  /** Another request with this key and body is running. */
  | { readonly outcome: 'in_progress' }
  /** The key was used for a different request. */
  | { readonly outcome: 'mismatch' }
  /** The request already ran: replay its response. */
  | { readonly outcome: 'completed'; readonly response: StoredResponse };

/**
 * Idempotency keys (the `Idempotency-Key` header). A key is claimed before the request runs,
 * then completed with the response (replayed to retries until it expires) or released after a
 * failure (so a retry runs again). Every operation is atomic, so concurrent duplicates see one
 * claim. The memory version serves one process; the Postgres version holds across instances.
 */
export interface IdempotencyStore {
  claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaim>;
  /** Stores the response. Returns false, and stores nothing, when the claim no longer holds. */
  complete(claim: IdempotencyClaimRef, response: StoredResponse): Promise<boolean>;
  /** Frees the key while it is still in progress. Does nothing when the claim no longer holds. */
  release(claim: IdempotencyClaimRef): Promise<void>;
  /** Deletes keys whose `expiresAt` is at or before `now`, and returns how many. */
  purgeExpired(now: Date): Promise<number>;
}
