import type { PrivacyRequest } from '../domain/privacy-requests.js';

/** Requests from people with no account to export or erase what Troupe keeps (#58). */
export interface PrivacyRequestRepository {
  insert(request: PrivacyRequest): Promise<void>;
  /** The request its link's token hashes to; locked with `forUpdate`, in the caller's unit. */
  byTokenHash(
    hash: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<PrivacyRequest | null>;
  /** Saves the request as done. */
  update(request: PrivacyRequest): Promise<void>;
  /**
   * Deletes the requests still pending that expired by `now`, with their addresses, and the done
   * ones made before `doneBefore`, and returns how many.
   */
  purge(now: Date, doneBefore: Date): Promise<number>;
}
