import { PreconditionFailed } from './errors.js';

/**
 * Optimistic concurrency. Every resource that several people edit carries a `version`: it starts
 * at FIRST_VERSION and grows by one with every change. A change names the version the caller last
 * saw, and only applies if that is still the current one, so nobody overwrites an edit they have
 * not seen. Over HTTP the version travels as the ETag (`If-Match: "3"`); MCP tools take it as an
 * argument.
 */
export const FIRST_VERSION = 1;

/**
 * Refuses a change made against an old version.
 *
 * @param current the version stored now (read with `getForUpdate`, inside the unit)
 * @param expected the version the caller last saw
 * @param what names the resource in the message, for example `task`
 * @throws PreconditionFailed `stale_version`, with `details.currentVersion`
 */
export function assertVersion(current: number, expected: number, what: string): void {
  if (current === expected) return;
  throw new PreconditionFailed(
    'stale_version',
    `This ${what} changed since you loaded it (it is now at version ${current}). Reload it and try again.`,
    { details: { currentVersion: current } },
  );
}

/** The version a change produces. */
export function nextVersion(current: number): number {
  return current + 1;
}
