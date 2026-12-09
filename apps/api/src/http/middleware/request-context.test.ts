import { describe, expect, it } from 'vitest';
import { loggedPath } from './request-context.js';

describe('loggedPath', () => {
  it.each([
    ['/api/v1/public/pages/Mx3d4QvQ8b2Lw1u0k9zZ7A', '/api/v1/public/pages/:token'],
    ['/api/v1/public/pages/anything-at-all', '/api/v1/public/pages/:token'],
    ['/api/v1/public/pages/token/more', '/api/v1/public/pages/:token/more'],
    ['/api/v1/public/invitations/preview', '/api/v1/public/invitations/preview'],
    ['/api/v1/pages/Mx3d4QvQ8b2Lw1u0k9zZ7A/applications', '/api/v1/pages/:token/applications'],
    [
      '/api/v1/pages/Mx3d4QvQ8b2Lw1u0k9zZ7A/uploads/00000000-0000-7000-8000-0000000000aa/complete',
      '/api/v1/pages/:token/uploads/00000000-0000-7000-8000-0000000000aa/complete',
    ],
    ['/api/v1/me/applications', '/api/v1/me/applications'],
    [
      '/api/v1/projects/00000000-0000-7000-8000-0000000000aa/page',
      '/api/v1/projects/00000000-0000-7000-8000-0000000000aa/page',
    ],
    ['/healthz', '/healthz'],
  ])("logs %s as %s: a project page's token never", (path, logged) => {
    expect(loggedPath(path)).toBe(logged);
  });
});
