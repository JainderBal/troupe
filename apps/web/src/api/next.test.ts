import { describe, expect, it } from 'vitest';
import { safeNext, signInPath } from './next';

describe('safeNext', () => {
  it('keeps a path on this site, with its query and fragment', () => {
    expect(safeNext('/projects/1')).toBe('/projects/1');
    expect(safeNext('/p/abc?ref=x#roles')).toBe('/p/abc?ref=x#roles');
  });

  it('never leaves the site', () => {
    for (const away of [
      'https://evil.example',
      '//evil.example/path',
      '/\\evil.example',
      'evil.example',
      'javascript:alert(1)',
      '',
      null,
      undefined,
    ]) {
      expect(safeNext(away)).toBe('/');
    }
    expect(safeNext('//evil.example', '/home')).toBe('/home');
  });
});

describe('signInPath', () => {
  it('comes back to where you were going', () => {
    expect(signInPath('/')).toBe('/sign-in');
    expect(signInPath('/projects/1?tab=money')).toBe('/sign-in?next=%2Fprojects%2F1%3Ftab%3Dmoney');
    expect(safeNext(new URLSearchParams(signInPath('/p/x?ref=y').split('?')[1]).get('next'))).toBe(
      '/p/x?ref=y',
    );
  });
});
