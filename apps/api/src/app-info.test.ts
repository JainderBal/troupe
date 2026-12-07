import { describe, expect, it } from 'vitest';
import { appInfo } from './app-info.js';

describe('appInfo', () => {
  it('names the API and its version', () => {
    expect(appInfo).toEqual({ name: 'troupe-api', apiVersion: 'v1' });
  });
});
