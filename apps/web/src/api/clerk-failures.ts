/** What Clerk's calls fail with: a ClerkError, and for API answers, each of its errors. */
export interface ClerkFailure {
  readonly code: string;
  readonly message: string;
  readonly longMessage?: string | undefined;
  readonly errors?: readonly { readonly code: string }[];
}

export const hasCode = (failure: ClerkFailure, code: string) =>
  failure.code === code || (failure.errors ?? []).some((e) => e.code === code);

/** Clerk's words, except where Troupe's say it better. */
export function sayFailure(failure: ClerkFailure): string {
  if (hasCode(failure, 'form_code_incorrect')) return 'That code isn’t right. Check the email.';
  if (hasCode(failure, 'verification_expired')) return 'That code has expired. Send a new one.';
  if (hasCode(failure, 'too_many_requests') || hasCode(failure, 'rate_limit_exceeded')) {
    return 'Too many tries. Wait a minute, then try again.';
  }
  if (hasCode(failure, 'form_param_format_invalid'))
    return 'Enter your email, like you@example.com.';
  return failure.longMessage || failure.message;
}
