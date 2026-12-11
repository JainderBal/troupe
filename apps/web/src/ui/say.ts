import { ApiError } from '../api/errors';

/** What to tell someone when a request failed. */
export function sayError(error: unknown, fallback = 'That didn’t work. Try again.'): string {
  return error instanceof ApiError ? error.message : fallback;
}
