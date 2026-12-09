import { z } from '@hono/zod-openapi';
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '../domain/pagination.js';

export const FieldErrorSchema = z
  .object({
    path: z.string().openapi({ example: 'body.shares.0.bps' }),
    message: z.string(),
    code: z.string().optional(),
  })
  .openapi('FieldError');

export const ProblemSchema = z
  .object({
    type: z.string().openapi({ example: 'urn:troupe:problem:not_found' }),
    title: z.string().openapi({ example: 'Not found' }),
    status: z.number().int().openapi({ example: 404 }),
    detail: z.string(),
    code: z.string().openapi({ example: 'project_not_found' }),
    requestId: z.string(),
    errors: z.array(FieldErrorSchema).optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('Problem', { description: 'RFC 9457 problem details.' });

const ERROR_DESCRIPTIONS = {
  400: 'The request does not match the API contract.',
  401: 'Not signed in, or the session is not valid.',
  403: 'Signed in, but not allowed to do this.',
  404: 'Not found, or not visible to the caller.',
  409: 'Conflicts with the current state.',
  410: 'No longer available: it expired.',
  412: 'The If-Match version is stale.',
  413: 'The request body is too large.',
  422: 'Breaks a domain rule.',
  429: 'Too many requests.',
  502: 'An upstream service failed.',
  503: 'Not set up on this server.',
} as const;

export type ErrorStatus = keyof typeof ERROR_DESCRIPTIONS;

/** OpenAPI response entries for the given error statuses, all with the Problem schema. */
export function problemResponses(...statuses: ErrorStatus[]) {
  return Object.fromEntries(
    statuses.map((status) => [
      status,
      {
        description: ERROR_DESCRIPTIONS[status],
        content: { 'application/problem+json': { schema: ProblemSchema } },
      },
    ]),
  ) as Record<
    ErrorStatus,
    {
      description: string;
      content: { 'application/problem+json': { schema: typeof ProblemSchema } };
    }
  >;
}

/** Query parameters every list takes: lists return `{ items, nextCursor }`. */
export const PageQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_LIMIT)
    .optional()
    .openapi({
      description: `Items per page, 1 to ${MAX_PAGE_LIMIT} (${DEFAULT_PAGE_LIMIT} if left out).`,
      example: DEFAULT_PAGE_LIMIT,
    }),
  cursor: z
    .string()
    .max(512)
    .optional()
    .openapi({ description: "The previous page's `nextCursor`, for the page after it." }),
});
