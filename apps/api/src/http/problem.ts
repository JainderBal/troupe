import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { DomainError, ErrorKind, FieldError } from '../domain/errors.js';

/** RFC 9457 problem details, plus Troupe's `code`, `requestId`, field `errors` and safe `details`. */
export interface Problem {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly code: string;
  readonly requestId: string;
  readonly errors?: readonly FieldError[];
  readonly details?: Readonly<Record<string, unknown>>;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export const STATUS_BY_KIND: Readonly<Record<ErrorKind, ContentfulStatusCode>> = {
  not_found: 404,
  forbidden: 403,
  unauthenticated: 401,
  validation: 422,
  conflict: 409,
  invalid_state: 409,
  gone: 410,
  precondition_failed: 412,
  rate_limited: 429,
  quota: 429,
  external_service: 502,
  unavailable: 503,
};

const TITLE_BY_KIND: Readonly<Record<ErrorKind, string>> = {
  not_found: 'Not found',
  forbidden: 'Forbidden',
  unauthenticated: 'Unauthenticated',
  validation: 'Validation failed',
  conflict: 'Conflict',
  invalid_state: 'Invalid state',
  gone: 'Gone',
  precondition_failed: 'Precondition failed',
  rate_limited: 'Too many requests',
  quota: 'Quota exceeded',
  external_service: 'Upstream service failed',
  unavailable: 'Not set up on this server',
};

/** Problem types are URNs: stable identifiers that never depend on where the API is hosted. */
export function problemType(name: string): string {
  return `urn:troupe:problem:${name}`;
}

export function problemFromDomainError(error: DomainError, requestId: string): Problem {
  return {
    type: problemType(error.kind),
    title: TITLE_BY_KIND[error.kind],
    status: STATUS_BY_KIND[error.kind],
    detail: error.message,
    code: error.code,
    requestId,
    ...('fieldErrors' in error && Array.isArray(error.fieldErrors) && error.fieldErrors.length > 0
      ? { errors: error.fieldErrors as readonly FieldError[] }
      : {}),
    ...(error.details === undefined ? {} : { details: error.details }),
  };
}

export function problemResponse(
  c: Context,
  problem: Problem,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return c.body(JSON.stringify(problem), problem.status as ContentfulStatusCode, {
    ...headers,
    'Content-Type': PROBLEM_CONTENT_TYPE,
  });
}
