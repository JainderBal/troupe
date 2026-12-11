import { describe, expect, it } from 'vitest';
import { hasCode, sayFailure } from './clerk-failures';

const failure = (code: string, inner: string[] = []) => ({
  code,
  message: `Clerk says ${code}`,
  longMessage: undefined,
  errors: inner.map((c) => ({ code: c })),
});

describe('Clerk failures', () => {
  it('finds a code on the error or on any of the API’s errors', () => {
    expect(hasCode(failure('form_identifier_not_found'), 'form_identifier_not_found')).toBe(true);
    expect(
      hasCode(failure('api_response_error', ['x', 'form_code_incorrect']), 'form_code_incorrect'),
    ).toBe(true);
    expect(hasCode(failure('api_response_error'), 'form_code_incorrect')).toBe(false);
  });

  it('says the common ones in Troupe’s words, and the rest in Clerk’s', () => {
    expect(sayFailure(failure('api_response_error', ['form_code_incorrect']))).toBe(
      'That code isn’t right. Check the email.',
    );
    expect(sayFailure(failure('verification_expired'))).toBe(
      'That code has expired. Send a new one.',
    );
    expect(sayFailure(failure('too_many_requests'))).toMatch(/^Too many tries/);
    expect(sayFailure(failure('something_else'))).toBe('Clerk says something_else');
    expect(sayFailure({ ...failure('x'), longMessage: 'The long version.' })).toBe(
      'The long version.',
    );
  });
});
