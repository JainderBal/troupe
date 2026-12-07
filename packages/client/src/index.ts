/**
 * Typed client for the Troupe API.
 *
 * The real client is generated from `apps/api/openapi.json` in #3. Until then this package only
 * reserves the name so Jainder's `apps/web` can depend on `@troupe/client` from day one.
 */
export const clientInfo = { name: '@troupe/client' } as const;
