import type { Context, ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ZodError } from 'zod';
import {
  type FieldError,
  isDomainError,
  Quota,
  RateLimited,
  Unauthenticated,
} from '../domain/errors.js';
import { NO_ERROR_REPORTER, type ErrorReporter } from '../ports/error-reporter.js';
import type { Logger } from '../ports/logger.js';
import { routeOf } from './middleware/tracing.js';
import { problemFromDomainError, problemResponse, problemType } from './problem.js';
import type { AppEnv } from './types.js';

const TARGET_PREFIX: Readonly<Record<string, string>> = {
  json: 'body',
  form: 'body',
  query: 'query',
  param: 'path',
  header: 'header',
  cookie: 'cookie',
};

function requestIdOf(c: Context<AppEnv>): string {
  return c.get('requestId') ?? 'unknown';
}

function loggerOf(c: Context<AppEnv>, fallback: Logger): Logger {
  return c.get('logger') ?? fallback;
}

/** Turns zod issues into field errors such as `body.shares.0.bps` or `query.limit`. */
export function fieldErrorsFromZod(error: ZodError, target: string): FieldError[] {
  const prefix = TARGET_PREFIX[target] ?? target;
  return error.issues.map((issue) => ({
    path: [prefix, ...issue.path.map(String)].join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

/** Request-shape problems (wrong types, missing fields) are 400s; domain rule breaks are 422s. */
export function invalidRequest(c: Context<AppEnv>, errors: FieldError[]): Response {
  return problemResponse(c, {
    type: problemType('invalid_request'),
    title: 'Invalid request',
    status: 400,
    detail: 'The request does not match the API contract.',
    code: 'invalid_request',
    requestId: requestIdOf(c),
    errors,
  });
}

/** A 400 for a request the route itself refuses, with its own `code`. */
export function badRequest(c: Context<AppEnv>, code: string, detail: string): Response {
  return problemResponse(c, {
    type: problemType(code),
    title: 'Bad request',
    status: 400,
    detail,
    code,
    requestId: requestIdOf(c),
  });
}

export function notFoundHandler(): NotFoundHandler<AppEnv> {
  return (c) =>
    problemResponse(c, {
      type: problemType('not_found'),
      title: 'Not found',
      status: 404,
      detail: `No route matches ${c.req.method} ${c.req.path}.`,
      code: 'route_not_found',
      requestId: requestIdOf(c),
    });
}

/** For the body-limit middleware, whose callback receives an untyped context. */
export function payloadTooLarge(c: Context, limitBytes: number): Response {
  const requestId: unknown = c.get('requestId');
  return problemResponse(c, {
    type: problemType('payload_too_large'),
    title: 'Payload too large',
    status: 413,
    detail: `Request bodies are limited to ${limitBytes} bytes.`,
    code: 'payload_too_large',
    requestId: typeof requestId === 'string' ? requestId : 'unknown',
  });
}

/** The codes of a 401 for a request that sent no credentials at all. */
const NO_CREDENTIALS = new Set(['unauthenticated', 'agent_token_missing']);

/**
 * The `WWW-Authenticate` challenge on a 401 (RFC 6750): `error="invalid_token"` when credentials
 * were sent and refused, none when there were none.
 */
export function bearerChallenge(code: string): string {
  return NO_CREDENTIALS.has(code)
    ? 'Bearer realm="troupe"'
    : 'Bearer realm="troupe", error="invalid_token"';
}

const HTTP_EXCEPTION_CODES: Readonly<Record<number, { code: string; title: string }>> = {
  400: { code: 'malformed_request', title: 'Bad request' },
  401: { code: 'unauthenticated', title: 'Unauthenticated' },
  413: { code: 'payload_too_large', title: 'Payload too large' },
  504: { code: 'request_timeout', title: 'Request timed out' },
};

/**
 * Answers every error as a problem document. A domain error is an answer; anything else is a bug,
 * logged with its stack and reported to the error tracker (#59) under the request's route.
 */
export function errorHandler(
  baseLogger: Logger,
  errors: ErrorReporter = NO_ERROR_REPORTER,
): ErrorHandler<AppEnv> {
  return (error, c) => {
    const requestId = requestIdOf(c);
    const logger = loggerOf(c, baseLogger);

    if (isDomainError(error)) {
      const problem = problemFromDomainError(error, requestId);
      const headers: Record<string, string> = {};
      if (error instanceof RateLimited || (error instanceof Quota && error.retryAfterSeconds)) {
        headers['Retry-After'] = String(error.retryAfterSeconds);
      }
      if (error instanceof Unauthenticated) {
        headers['WWW-Authenticate'] = bearerChallenge(error.code);
      }
      if (problem.status >= 500) {
        // The caller is shown the detail too: for a service that failed, it can name the request
        // to find in that service's logs, such as Stripe's.
        logger.warn(
          { code: error.code, status: problem.status, detail: problem.detail },
          'domain error',
        );
      } else {
        logger.debug({ code: error.code, status: problem.status }, 'domain error');
      }
      return problemResponse(c, problem, headers);
    }

    if (error instanceof HTTPException) {
      const known = HTTP_EXCEPTION_CODES[error.status] ?? { code: 'http_error', title: 'Error' };
      return problemResponse(c, {
        type: problemType(known.code),
        title: known.title,
        status: error.status,
        detail: error.message || known.title,
        code: known.code,
        requestId,
      });
    }

    logger.error(
      {
        err:
          error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : String(error),
      },
      'unhandled error',
    );
    errors.report(error, {
      source: 'http',
      where: `${c.req.method} ${routeOf(c)}`,
      ...(requestId === undefined ? {} : { id: requestId }),
    });
    return problemResponse(c, {
      type: problemType('internal_error'),
      title: 'Internal server error',
      status: 500,
      detail: 'Something went wrong. Quote the request id if you report it.',
      code: 'internal_error',
      requestId,
    });
  };
}
