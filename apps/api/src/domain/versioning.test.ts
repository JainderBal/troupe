import { describe, expect, it } from 'vitest';
import { PreconditionFailed } from './errors.js';
import { assertVersion, FIRST_VERSION, nextVersion } from './versioning.js';

describe('versioning', () => {
  it('starts at 1 and grows by one per change', () => {
    expect(FIRST_VERSION).toBe(1);
    expect(nextVersion(FIRST_VERSION)).toBe(2);
    expect(nextVersion(41)).toBe(42);
  });

  it('accepts a change made against the current version', () => {
    expect(() => {
      assertVersion(3, 3, 'task');
    }).not.toThrow();
  });

  it('refuses a stale version and reports the current one', () => {
    let caught: unknown;
    try {
      assertVersion(5, 3, 'task');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PreconditionFailed);
    expect(caught).toMatchObject({
      kind: 'precondition_failed',
      code: 'stale_version',
      details: { currentVersion: 5 },
    });
    expect((caught as Error).message).toBe(
      'This task changed since you loaded it (it is now at version 5). Reload it and try again.',
    );
  });

  it('also refuses a version from the future', () => {
    expect(() => {
      assertVersion(2, 9, 'note');
    }).toThrow(PreconditionFailed);
  });
});
