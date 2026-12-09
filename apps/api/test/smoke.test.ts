import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { listeningPort, startMain } from './support/main-process.js';

const apiRoot = fileURLToPath(new URL('..', import.meta.url));

/** Runs the smoke script as an operator does, on Node alone, with only the given variables. */
async function smoke(args: readonly string[], env: Readonly<Record<string, string>> = {}) {
  const child = spawn(process.execPath, ['scripts/smoke.ts', ...args], {
    cwd: apiRoot,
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
  const [code] = (await once(child, 'close')) as [number | null];
  return { code, stdout, stderr, lines: stdout.trim().split('\n') };
}

const servers: Server[] = [];

async function serve(handler: RequestListener): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

describe('smoke script', () => {
  it('passes against a running API, and connects as Claude Code with an agent token', async () => {
    const run = startMain({ NODE_ENV: 'test', LOG_LEVEL: 'info', PORT: '0' });
    try {
      const url = `http://127.0.0.1:${await listeningPort(run)}`;
      const issued = await fetch(`${url}/api/v1/me/tokens`, {
        method: 'POST',
        headers: { 'X-Dev-User': 'ada', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Smoke test' }),
      });
      const { secret } = (await issued.json()) as { secret: string };

      const plain = await smoke(['--url', `${url}/`, '--wait', '10']);
      expect(plain.code).toBe(0);
      expect(plain.lines).toEqual([
        `Smoke test of ${url}`,
        expect.stringMatching(/^✔ awake: \/healthz answered 200 after \d+\.\d s$/),
        expect.stringMatching(/^✔ ready: \/readyz answered 200(: .+ ok)?$/),
        expect.stringMatching(/^✔ API description: OpenAPI 3\.1\.0, \d+ paths$/),
        '✔ sign-in required: /api/v1/me answered 401 unauthenticated',
        '✔ webhooks signed: an unsigned Clerk webhook answered 400 webhook_signature_invalid',
        '✔ agent token required: /mcp answered 401 agent_token_missing',
        'Smoke test passed: 6 checks.',
      ]);

      const agent = await smoke(['--url', url, '--wait', '10'], { SMOKE_AGENT_TOKEN: secret });
      expect(agent.code).toBe(0);
      expect(agent.lines.at(-2)).toMatch(/^✔ Claude Code connects: whoami answered for /);
      expect(agent.lines.at(-1)).toBe('Smoke test passed: 7 checks.');
      expect(agent.stdout + agent.stderr).not.toContain(secret);

      const forged = await smoke(['--url', url, '--wait', '10'], {
        SMOKE_AGENT_TOKEN: `trp_${'x'.repeat(43)}`,
      });
      expect(forged.code).toBe(1);
      expect(forged.lines.at(-2)).toMatch(/^✘ Claude Code connects: /);
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 60_000);

  it('names each check that gets the wrong answer, and fails', async () => {
    const port = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });

    const result = await smoke(['--url', `http://127.0.0.1:${port}`, '--wait', '5']);
    expect(result.code).toBe(1);
    expect(result.lines).toEqual([
      `Smoke test of http://127.0.0.1:${port}`,
      expect.stringMatching(/^✔ awake: /),
      '✔ ready: /readyz answered 200',
      '✘ API description: /api/openapi.json is not the API description',
      '✘ sign-in required: /api/v1/me without a session answered 200, not 401: {}',
      '✘ webhooks signed: an unsigned Clerk webhook answered 200, not 400: {}',
      '✘ agent token required: /mcp without a token answered 200, not 401: {}',
      'Smoke test failed: 4 of 6 checks.',
    ]);
  });

  it('names the readiness checks that fail', async () => {
    const port = await serve((request, response) => {
      const ready = request.url !== '/readyz';
      response.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          status: ready ? 'ready' : 'not_ready',
          checks: [
            { name: 'database', status: 'failing' },
            { name: 'job queue', status: 'ok' },
          ],
        }),
      );
    });
    const result = await smoke(['--url', `http://127.0.0.1:${port}`, '--wait', '5']);
    expect(result.lines[2]).toBe('✘ ready: /readyz answered 503, failing: database');
  });

  it('waits for a sleeping service, then gives up when nothing answers', async () => {
    let calls = 0;
    const port = await serve((_request, response) => {
      calls += 1;
      // Asleep for the first two calls, as a host answers while a service wakes.
      response.writeHead(calls <= 2 ? 503 : 200).end();
    });
    const woken = await smoke(['--url', `http://127.0.0.1:${port}`, '--wait', '10']);
    expect(woken.lines[1]).toMatch(/^✔ awake: \/healthz answered 200 after [2-9]\.\d s$/);

    const closed = await serve(() => undefined);
    await new Promise((resolve) => servers.pop()?.close(resolve));
    const result = await smoke(['--url', `http://127.0.0.1:${closed}`, '--wait', '1']);
    expect(result.code).toBe(1);
    expect(result.lines).toEqual([
      `Smoke test of http://127.0.0.1:${closed}`,
      expect.stringMatching(/^✘ awake: .*ECONNREFUSED.*, after waiting 1\.0 s$/),
      'Smoke test failed: the service did not answer.',
    ]);
  }, 30_000);

  it('refuses a bad command line', async () => {
    for (const args of [[], ['--url', 'ftp://files.troupe.test'], ['--url', 'x', '--wait', '-1']]) {
      const result = await smoke(args);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('Usage: pnpm smoke --url');
    }
    expect((await smoke(['--url', 'https://troupe.test', '--wait', 'soon'])).stderr).toContain(
      '--wait must be a whole number of seconds',
    );
  });
});
