import { beforeEach, describe, expect, it } from 'vitest';
import type {
  IdempotencyClaimRequest,
  IdempotencyStore,
  StoredResponse,
} from '../../src/ports/idempotency.js';

const START = new Date('2026-02-01T10:00:00.000Z');
const LEASE_MS = 60_000;
const TTL_MS = 24 * 60 * 60_000;

const CREATED: StoredResponse = {
  status: 201,
  headers: { 'content-type': 'application/json', location: '/api/v1/notes/n1' },
  body: '{"id":"n1","title":"Launch plan"}',
};

function at(ms: number): Date {
  return new Date(START.getTime() + ms);
}

/**
 * The contract every IdempotencyStore version passes. `create` returns a fresh, empty store for
 * each test.
 */
export function idempotencyStoreContract(
  name: string,
  create: () => Promise<IdempotencyStore>,
): void {
  describe(`IdempotencyStore contract (${name})`, () => {
    let store: IdempotencyStore;
    let claims: number;

    beforeEach(async () => {
      store = await create();
      claims = 0;
    });

    /** A claim by a new request; same caller, key and body unless overridden. */
    function request(overrides: Partial<IdempotencyClaimRequest> = {}): IdempotencyClaimRequest {
      const now = overrides.now ?? START;
      claims += 1;
      return {
        scope: 'user:u1',
        key: 'key-1',
        claimId: `claim-${claims}`,
        fingerprint: 'fp-create-note',
        now,
        lockedUntil: new Date(now.getTime() + LEASE_MS),
        expiresAt: new Date(now.getTime() + TTL_MS),
        ...overrides,
      };
    }

    it('claims a new key once', async () => {
      expect(await store.claim(request())).toEqual({ outcome: 'claimed' });
      expect(await store.claim(request())).toEqual({ outcome: 'in_progress' });
    });

    it('replays the stored response to the same request', async () => {
      const first = request();
      await store.claim(first);
      expect(await store.complete(first, CREATED)).toBe(true);
      expect(await store.claim(request({ now: at(60 * 60_000) }))).toEqual({
        outcome: 'completed',
        response: CREATED,
      });
    });

    it('stores an empty response exactly', async () => {
      const first = request();
      await store.claim(first);
      const noContent: StoredResponse = { status: 204, headers: {}, body: '' };
      await store.complete(first, noContent);
      expect(await store.claim(request())).toEqual({ outcome: 'completed', response: noContent });
    });

    it('refuses the key for a different request, running or completed', async () => {
      const first = request();
      await store.claim(first);
      expect(await store.claim(request({ fingerprint: 'fp-other' }))).toEqual({
        outcome: 'mismatch',
      });
      await store.complete(first, CREATED);
      expect(await store.claim(request({ fingerprint: 'fp-other' }))).toEqual({
        outcome: 'mismatch',
      });
    });

    it('frees the key on release, so a retry runs again', async () => {
      const first = request();
      await store.claim(first);
      await store.release(first);
      expect(await store.claim(request({ fingerprint: 'fp-fixed-body' }))).toEqual({
        outcome: 'claimed',
      });
    });

    it('lets only the holder complete or release a running key', async () => {
      const first = request();
      await store.claim(first);
      const other = { ...first, claimId: 'someone-else' };
      expect(await store.complete(other, CREATED)).toBe(false);
      await store.release(other);
      expect(await store.claim(request())).toEqual({ outcome: 'in_progress' });

      expect(await store.complete(first, CREATED)).toBe(true);
      expect(await store.complete(first, { ...CREATED, status: 200 })).toBe(false);
      await store.release(first);
      expect(await store.claim(request())).toEqual({ outcome: 'completed', response: CREATED });
    });

    it('hands an abandoned claim to the same request once its lease ends', async () => {
      const first = request();
      await store.claim(first);
      expect(await store.claim(request({ now: at(LEASE_MS - 1) }))).toEqual({
        outcome: 'in_progress',
      });
      expect(await store.claim(request({ now: at(LEASE_MS), fingerprint: 'fp-other' }))).toEqual({
        outcome: 'mismatch',
      });

      const retry = request({ now: at(LEASE_MS) });
      expect(await store.claim(retry)).toEqual({ outcome: 'claimed' });
      expect(await store.complete(first, CREATED)).toBe(false);
      expect(await store.complete(retry, CREATED)).toBe(true);
    });

    it('forgets a key once it expires', async () => {
      const first = request();
      await store.claim(first);
      await store.complete(first, CREATED);
      expect(await store.claim(request({ now: at(TTL_MS), fingerprint: 'fp-other' }))).toEqual({
        outcome: 'claimed',
      });
    });

    it('keeps callers and keys apart', async () => {
      await store.claim(request());
      expect(await store.claim(request({ scope: 'user:u2' }))).toEqual({ outcome: 'claimed' });
      expect(await store.claim(request({ key: 'key-2' }))).toEqual({ outcome: 'claimed' });
    });

    it('purges expired keys only', async () => {
      await store.claim(request({ key: 'old' }));
      await store.claim(request({ key: 'new', now: at(TTL_MS / 2) }));
      expect(await store.purgeExpired(at(TTL_MS))).toBe(1);
      expect(await store.purgeExpired(at(TTL_MS))).toBe(0);
      expect(
        await store.claim(request({ key: 'new', now: at(TTL_MS), fingerprint: 'fp-other' })),
      ).toEqual({ outcome: 'mismatch' });
    });

    it('hands one claim to concurrent duplicates', async () => {
      const outcomes = await Promise.all(Array.from({ length: 10 }, () => store.claim(request())));
      const counts = outcomes.reduce<Record<string, number>>((tally, { outcome }) => {
        tally[outcome] = (tally[outcome] ?? 0) + 1;
        return tally;
      }, {});
      expect(counts).toEqual({ claimed: 1, in_progress: 9 });
    });
  });
}
