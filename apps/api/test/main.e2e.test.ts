import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Runs the real entry point in a child process: config validation, the composition root, the
 * listening server and SIGTERM handling, exactly as the hosting platform would.
 */
const apiRoot = fileURLToPath(new URL('..', import.meta.url));

function startMain(env: Readonly<Record<string, string>>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: apiRoot,
    // Only what the test sets: the developer's own environment and .env never leak in.
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const closed = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
  return { child, closed, output: () => ({ stdout, stderr }) };
}

function logLines(stdout: string): Record<string, unknown>[] {
  return stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for the server.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('main', () => {
  it('serves requests, then exits 0 after SIGTERM', async () => {
    const run = startMain({ NODE_ENV: 'test', LOG_LEVEL: 'info', PORT: '0' });
    try {
      const port = await waitFor(() => {
        const line = logLines(run.output().stdout).find((entry) => entry.msg === 'listening');
        return typeof line?.port === 'number' ? line.port : undefined;
      });

      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(health.status).toBe(200);
      const meta = await fetch(`http://127.0.0.1:${port}/api/v1/meta`);
      expect(await meta.json()).toEqual({ name: 'troupe-api', apiVersion: 'v1' });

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
