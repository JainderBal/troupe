import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';

/**
 * HTTP side of optimistic concurrency (see `domain/versioning.ts`). A versioned resource is sent
 * with its version as a strong ETag (`ETag: "3"`), and every change to it must carry that ETag
 * back (`If-Match: "3"`). Routes declare the header with `IfMatchHeaderSchema`, so the typed client
 * requires it and a missing or malformed value is a 400 before the handler runs.
 *
 * `W/"3"` is accepted too: some proxies weaken ETags when they compress a response, and the
 * version means the same thing either way. `*` is refused, because a change must name the version
 * it was made against.
 */
const IF_MATCH = /^(?:W\/)?"([1-9][0-9]{0,8})"$/;

export function etag(version: number): string {
  return `"${version}"`;
}

/** Sends the resource's version as its ETag, for the client to send back in If-Match. */
export function setETag(c: Context, version: number): void {
  c.header('ETag', etag(version));
}

/**
 * The version named by an If-Match value that passed `IfMatchHeaderSchema`.
 *
 * @throws Error for a value the schema would have refused (a route that forgot the schema).
 */
export function versionFromIfMatch(value: string): number {
  const digits = IF_MATCH.exec(value)?.[1];
  if (digits === undefined) {
    throw new Error('If-Match must be validated with IfMatchHeaderSchema before it is read.');
  }
  return Number(digits);
}

/** Request headers for routes that change a versioned resource. */
export const IfMatchHeaderSchema = z.object({
  'if-match': z
    .string()
    .regex(IF_MATCH, 'Send the ETag you last loaded, for example "3".')
    .openapi({
      description: 'The ETag of the version you last loaded. A stale version is refused with 412.',
      example: '"3"',
    }),
});

/** Response headers for routes that return a versioned resource. */
export const ETagHeaderSchema = z.object({
  ETag: z.string().openapi({
    description: 'The version of the resource. Send it back in If-Match to change it.',
    example: '"3"',
  }),
});
