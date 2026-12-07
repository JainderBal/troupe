import { describe, expect, it } from 'vitest';
import {
  Conflict,
  DomainError,
  ExternalService,
  Forbidden,
  InvalidState,
  isDomainError,
  NotFound,
  PreconditionFailed,
  Quota,
  RateLimited,
  Unauthenticated,
  Unavailable,
  Validation,
} from './errors.js';

describe('DomainError hierarchy', () => {
  it.each([
    [new NotFound('project_not_found', 'Project not found'), 'not_found', 'NotFound'],
    [new Forbidden('not_owner', 'Owners only'), 'forbidden', 'Forbidden'],
    [new Unauthenticated('no_session', 'Sign in first'), 'unauthenticated', 'Unauthenticated'],
    [new Conflict('handle_taken', 'Taken'), 'conflict', 'Conflict'],
    [new InvalidState('project_done', 'Done'), 'invalid_state', 'InvalidState'],
    [new PreconditionFailed('stale_version', 'Stale'), 'precondition_failed', 'PreconditionFailed'],
  ] as const)('%s has kind %s', (error, kind, name) => {
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(Error);
    expect(error.kind).toBe(kind);
    expect(error.name).toBe(name);
    expect(isDomainError(error)).toBe(true);
  });

  it('keeps the code, message, details and cause', () => {
    const cause = new Error('db down');
    const error = new Conflict('version_conflict', 'Someone else saved first', {
      details: { currentVersion: 3 },
      cause,
    });
    expect(error.code).toBe('version_conflict');
    expect(error.message).toBe('Someone else saved first');
    expect(error.details).toEqual({ currentVersion: 3 });
    expect(error.cause).toBe(cause);
  });

  it('carries field errors on validation errors', () => {
    const error = new Validation('invalid_split', 'Bad split', [
      { path: 'shares.0.bps', message: 'Too big' },
    ]);
    expect(error.kind).toBe('validation');
    expect(error.fieldErrors).toEqual([{ path: 'shares.0.bps', message: 'Too big' }]);
    expect(new Validation('x', 'y').fieldErrors).toEqual([]);
  });

  it('carries retry hints on rate limits and quotas', () => {
    const limited = new RateLimited('too_many_requests', 'Slow down', 30);
    expect(limited.kind).toBe('rate_limited');
    expect(limited.retryAfterSeconds).toBe(30);
    expect(limited.details).toEqual({ retryAfterSeconds: 30 });

    const quota = new Quota('brief_quota', 'Daily limit reached', 3600);
    expect(quota.kind).toBe('quota');
    expect(quota.retryAfterSeconds).toBe(3600);
    expect(new Quota('export_quota', 'Limit reached').retryAfterSeconds).toBeUndefined();
  });

  it('names the failing service on external errors', () => {
    const error = new ExternalService('stripe', 'stripe_unavailable', 'Stripe did not answer', {
      details: { attempt: 2 },
    });
    expect(error.kind).toBe('external_service');
    expect(error.service).toBe('stripe');
    expect(error.details).toEqual({ attempt: 2, service: 'stripe' });
  });

  it('says what this server is not set up for', () => {
    const error = new Unavailable('storage_not_configured', 'No file storage is set up');
    expect(error.kind).toBe('unavailable');
    expect(isDomainError(error)).toBe(true);
  });

  it('does not treat plain errors as domain errors', () => {
    expect(isDomainError(new Error('boom'))).toBe(false);
    expect(isDomainError('boom')).toBe(false);
    expect(isDomainError(undefined)).toBe(false);
  });
});
