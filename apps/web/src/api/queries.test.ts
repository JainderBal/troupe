import { describe, expect, it } from 'vitest';
import { ApiError } from './errors';
import { shouldRetry } from './queries';

describe('shouldRetry', () => {
  it('asks again after a failure the API might get over, twice at most', () => {
    expect(shouldRetry(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(shouldRetry(1, new ApiError(503, null))).toBe(true);
    expect(shouldRetry(0, new ApiError(429, null))).toBe(true);
    expect(shouldRetry(2, new ApiError(503, null))).toBe(false);
  });

  it('doesn’t ask again after a refusal', () => {
    expect(shouldRetry(0, new ApiError(401, null))).toBe(false);
    expect(shouldRetry(0, new ApiError(404, null))).toBe(false);
    expect(shouldRetry(0, new ApiError(409, null))).toBe(false);
  });
});
