import { describe, expect, it } from 'vitest';
import { listeningPort, logLines, startMain } from './support/main-process.js';

/**
 * Runs the real entry point in a child process: config validation, the composition root, the
 * listening server and SIGTERM handling, exactly as the hosting platform would.
 */
describe('main', () => {
  it('serves requests, then exits 0 after SIGTERM', async () => {
    const run = startMain({ NODE_ENV: 'test', LOG_LEVEL: 'info', PORT: '0' });
    try {
      const port = await listeningPort(run);

      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(health.status).toBe(200);
      const meta = await fetch(`http://127.0.0.1:${port}/api/v1/meta`);
      expect(await meta.json()).toEqual({
        name: 'troupe-api',
        apiVersion: 'v1',
        signIn: { mode: 'dev' },
      });
      const signedOut = await fetch(`http://127.0.0.1:${port}/api/v1/me`);
      expect(signedOut.status).toBe(401);
      const me = await fetch(`http://127.0.0.1:${port}/api/v1/me`, {
        headers: { 'X-Dev-User': 'ada' },
      });
      expect(await me.json()).toMatchObject({ email: 'ada@dev.troupe.localhost' });

      run.child.kill('SIGTERM');
      const [code] = await run.closed;
      expect(code).toBe(0);
      const messages = logLines(run.output().stdout).map((entry) => entry.msg);
      expect(messages).toEqual(
        expect.arrayContaining(['shutdown requested', 'server closed', 'shutdown complete']),
      );
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 30_000);

  it('refuses to start with bad configuration and never prints the values', async () => {
    const run = startMain({
      NODE_ENV: 'production',
      PORT: 'port-LEAK1',
      AUTH_MODE: 'dev',
      // A fake live key: the test proves it is refused and never printed.
      STRIPE_SECRET_KEY: 'sk_live_LEAKME42', // gitleaks:allow
    });
    const [code] = await run.closed;
    expect(code).toBe(1);
    const { stdout, stderr } = run.output();
    expect(stderr).toContain('Invalid configuration');
    for (const name of ['PORT', 'AUTH_MODE', 'STRIPE_SECRET_KEY', 'DATA_DRIVER']) {
      expect(stderr).toContain(`  - ${name}: `);
    }
    expect(stdout + stderr).not.toContain('LEAK');
  }, 30_000);
});
