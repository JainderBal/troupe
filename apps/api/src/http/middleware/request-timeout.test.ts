import { describe, expect, it } from 'vitest';
import type { EmailService } from '../../services/email/email-service.js';
import { createTestApp, TEST_WEB_ORIGIN } from '../../testing/http.js';
import type { Problem } from '../problem.js';
import { REQUEST_TIMEOUT_DETAIL, staysOpen } from './request-timeout.js';

describe('requestTimeout', () => {
  it('answers a request still running after the timeout with a 504, as the browser can read', async () => {
    // The development mailbox, whose store never answers.
    const stuck = { mailbox: () => new Promise<never>(() => undefined) } as unknown as EmailService;
    const { app, logger } = createTestApp({ email: stuck, settings: { requestTimeoutMs: 20 } });

    const response = await app.request('/api/dev/mailbox', {
      headers: { Origin: TEST_WEB_ORIGIN, 'X-Request-Id': 'req-stuck' },
    });

    expect(response.status).toBe(504);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('access-control-allow-origin')).toBe(TEST_WEB_ORIGIN);
    expect((await response.json()) as Problem).toMatchObject({
      status: 504,
      code: 'request_timeout',
      title: 'Request timed out',
      detail: REQUEST_TIMEOUT_DETAIL,
      requestId: 'req-stuck',
    });
    expect(logger.entries).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'request timed out' }),
    );
  });

  it('answers a request that finishes in time as it would without the timeout', async () => {
    const { app } = createTestApp({ settings: { requestTimeoutMs: 1_000 } });

    const response = await app.request('/api/dev/mailbox');

    expect(response.status).toBe(200);
  });
});

describe('staysOpen', () => {
  it.each([
    ['GET', '/api/v1/realtime/me/stream'],
    ['GET', '/api/v1/realtime/projects/0190a0b0-0000-7000-8000-000000000001/stream'],
    ['PUT', '/api/v1/uploads/token'],
  ])('lets %s %s run as long as it takes', (method, path) => {
    expect(staysOpen(method, path)).toBe(true);
  });

  it.each([
    ['GET', '/api/v1/me'],
    ['GET', '/api/v1/downloads/token'],
    ['POST', '/api/v1/uploads/token'],
    ['GET', '/api/v1/realtime/me/stream/more'],
    ['POST', '/api/v1/projects/0190a0b0-0000-7000-8000-000000000001/assets/uploads'],
  ])('times out %s %s', (method, path) => {
    expect(staysOpen(method, path)).toBe(false);
  });
});
