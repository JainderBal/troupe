/**
 * The shared error vocabulary. Services throw these; controllers map them to HTTP statuses
 * (problem+json) and MCP tool errors. Nothing outside the domain decides what an error *means*.
 */
export type ErrorKind =
  | 'not_found'
  | 'forbidden'
  | 'unauthenticated'
  | 'validation'
  | 'conflict'
  | 'invalid_state'
  | 'gone'
  | 'precondition_failed'
  | 'rate_limited'
  | 'quota'
  | 'external_service'
  | 'unavailable';

/** One field-level problem, addressed by a dotted path such as `shares.2.bps`. */
export interface FieldError {
  readonly path: string;
  readonly message: string;
  readonly code?: string;
}

export interface DomainErrorOptions {
  /** Safe, non-secret facts that help the caller (for example the current version). */
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

export abstract class DomainError extends Error {
  abstract readonly kind: ErrorKind;
  /** A stable, machine-readable code such as `project_not_found`. */
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code: string, message: string, options: DomainErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.details = options.details;
  }
}

/** The resource does not exist, or the caller may not know that it exists. */
export class NotFound extends DomainError {
  readonly kind = 'not_found';
}

/** The caller is known but lacks the right to do this. */
export class Forbidden extends DomainError {
  readonly kind = 'forbidden';
}

/** The caller could not be identified. */
export class Unauthenticated extends DomainError {
  readonly kind = 'unauthenticated';
}

/** The input breaks a domain rule. */
export class Validation extends DomainError {
  readonly kind = 'validation';
  readonly fieldErrors: readonly FieldError[];

  constructor(
    code: string,
    message: string,
    fieldErrors: readonly FieldError[] = [],
    options: DomainErrorOptions = {},
  ) {
    super(code, message, options);
    this.fieldErrors = fieldErrors;
  }
}

/** The request clashes with existing data (a duplicate, a lost race, a taken name). */
export class Conflict extends DomainError {
  readonly kind = 'conflict';
}

/** The resource is not in a state that allows this action. */
export class InvalidState extends DomainError {
  readonly kind = 'invalid_state';
}

/** It existed but is no longer available, for good: an expired invitation or link. */
export class Gone extends DomainError {
  readonly kind = 'gone';
}

/** The caller's version of the resource is stale (If-Match did not match). */
export class PreconditionFailed extends DomainError {
  readonly kind = 'precondition_failed';
}

/** Too many requests in a time window. */
export class RateLimited extends DomainError {
  readonly kind = 'rate_limited';
  readonly retryAfterSeconds: number;

  constructor(code: string, message: string, retryAfterSeconds: number) {
    super(code, message, { details: { retryAfterSeconds } });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A usage quota (daily briefs, exports, ...) is used up. */
export class Quota extends DomainError {
  readonly kind = 'quota';
  readonly retryAfterSeconds: number | undefined;

  constructor(code: string, message: string, retryAfterSeconds?: number) {
    super(code, message, retryAfterSeconds === undefined ? {} : { details: { retryAfterSeconds } });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A dependency outside Troupe (Stripe, Clerk, email, storage) failed. */
export class ExternalService extends DomainError {
  readonly kind = 'external_service';
  readonly service: string;

  constructor(service: string, code: string, message: string, options: DomainErrorOptions = {}) {
    super(code, message, { ...options, details: { ...options.details, service } });
    this.service = service;
  }
}

/**
 * Something this server is not set up for, such as file uploads without storage (#32): 503 until
 * its operator sets it up. Unlike `ExternalService`, nothing failed, so retrying will not help.
 */
export class Unavailable extends DomainError {
  readonly kind = 'unavailable';
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
