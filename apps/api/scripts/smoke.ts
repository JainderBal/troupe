/**
 * Checks a running Troupe API from the outside, as after each deploy (#32):
 *
 *   pnpm smoke --url https://troupe-api.onrender.com
 *
 * Each check is a request that needs no account, answered the way a healthy deployment answers
 * it. A free Render service sleeps when idle and takes about a minute to wake, so the first
 * request is retried for up to `--wait` seconds (120 by default). With `SMOKE_AGENT_TOKEN` set to
 * an agent token made in Troupe, it also connects as Claude Code does and calls `whoami`; the
 * token is never printed. Exits 1 when a check fails, and 2 on a bad command line.
 *
 * It needs nothing but Node 24, which strips the types: CI runs it with no install.
 */
import { parseArgs } from 'node:util';

/** How long one request may take: a waking service holds the first one. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Pause between attempts while the service wakes. */
const RETRY_MS = 2_000;

/** A check that did not get the answer it expects; its message says what came instead. */
class CheckFailed extends Error {}

interface Check {
  readonly name: string;
  /** Resolves with what was seen, or rejects with `CheckFailed`. */
  readonly run: (base: string) => Promise<string>;
}

function usage(problem: string): never {
  process.stderr.write(
    `${problem}\nUsage: pnpm smoke --url <https://your-api.example> [--wait <seconds>]\n`,
  );
  process.exit(2);
}

function commandLine(): { base: string; waitMs: number } {
  let values: { url?: string; wait?: string };
  try {
    ({ values } = parseArgs({
      options: { url: { type: 'string' }, wait: { type: 'string', default: '120' } },
    }));
  } catch (error) {
    usage(error instanceof Error ? error.message : String(error));
  }
  if (values.url === undefined) usage('--url is required.');
  if (!URL.canParse(values.url) || !/^https?:$/.test(new URL(values.url).protocol)) {
    usage('--url must be an http(s) URL.');
  }
  const wait = Number(values.wait);
  if (!Number.isInteger(wait) || wait < 0 || wait > 900) {
    usage('--wait must be a whole number of seconds from 0 to 900.');
  }
  return { base: new URL(values.url).origin, waitMs: wait * 1_000 };
}

function request(base: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function seconds(ms: number): string {
  return `${(ms / 1_000).toFixed(1)} s`;
}

/** Why a request got no answer, without a stack: a timeout, or the cause fetch gives. */
function reason(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return `no answer within ${seconds(REQUEST_TIMEOUT_MS)}`;
  }
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error) return cause.message;
  return error instanceof Error ? error.message : String(error);
}

async function expectStatus(response: Response, status: number, what: string): Promise<void> {
  if (response.status === status) return;
  const body = (await response.text()).slice(0, 200);
  throw new CheckFailed(`${what} answered ${response.status}, not ${status}: ${body}`);
}

/** A problem+json body's `code`, after checking it is one. */
async function problemCode(response: Response, what: string): Promise<string> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.startsWith('application/problem+json')) {
    throw new CheckFailed(`${what} answered ${type || 'no content type'}, not a problem`);
  }
  const { code } = (await response.json()) as { code?: unknown };
  if (typeof code !== 'string') throw new CheckFailed(`${what} answered a problem with no code`);
  return code;
}

/** Retries `/healthz` until it answers 200 or the wait is over, as a sleeping service wakes. */
async function wake(base: string, waitMs: number): Promise<string> {
  const started = Date.now();
  for (;;) {
    let seen: string;
    try {
      const response = await request(base, '/healthz');
      if (response.status === 200) {
        return `/healthz answered 200 after ${seconds(Date.now() - started)}`;
      }
      seen = `/healthz answered ${response.status}`;
    } catch (error) {
      seen = reason(error);
    }
    const left = waitMs - (Date.now() - started);
    if (left <= 0) throw new CheckFailed(`${seen}, after waiting ${seconds(waitMs)}`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(RETRY_MS, left)));
  }
}

const CHECKS: readonly Check[] = [
  {
    name: 'ready',
    async run(base) {
      // With Postgres, its checks include the database, reached once migrations have run.
      const response = await request(base, '/readyz');
      const body = (await response.json().catch(() => null)) as {
        checks?: { name: string; status: string }[];
      } | null;
      const checks = body?.checks ?? [];
      const names = (status: (value: string) => boolean) =>
        checks
          .filter((check) => status(check.status))
          .map((check) => check.name)
          .join(', ');
      if (response.status === 200) {
        return `/readyz answered 200${checks.length > 0 ? `: ${names(() => true)} ok` : ''}`;
      }
      const failing = names((status) => status !== 'ok');
      throw new CheckFailed(
        `/readyz answered ${response.status}${failing === '' ? '' : `, failing: ${failing}`}`,
      );
    },
  },
  {
    name: 'API description',
    async run(base) {
      const response = await request(base, '/api/openapi.json');
      await expectStatus(response, 200, '/api/openapi.json');
      const spec = (await response.json()) as {
        openapi?: unknown;
        paths?: Record<string, unknown>;
      };
      if (typeof spec.openapi !== 'string' || spec.paths?.['/api/v1/me'] === undefined) {
        throw new CheckFailed('/api/openapi.json is not the API description');
      }
      return `OpenAPI ${spec.openapi}, ${Object.keys(spec.paths).length} paths`;
    },
  },
  {
    name: 'sign-in required',
    async run(base) {
      const response = await request(base, '/api/v1/me');
      await expectStatus(response, 401, '/api/v1/me without a session');
      return `/api/v1/me answered 401 ${await problemCode(response, '/api/v1/me')}`;
    },
  },
  {
    name: 'webhooks signed',
    async run(base) {
      const response = await request(base, '/api/webhooks/clerk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      await expectStatus(response, 400, 'an unsigned Clerk webhook');
      const code = await problemCode(response, 'an unsigned Clerk webhook');
      if (code !== 'webhook_signature_invalid') {
        throw new CheckFailed(`an unsigned Clerk webhook answered ${code}`);
      }
      return `an unsigned Clerk webhook answered 400 ${code}`;
    },
  },
  {
    name: 'agent token required',
    async run(base) {
      const response = await request(base, '/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      await expectStatus(response, 401, '/mcp without a token');
      const challenge = response.headers.get('www-authenticate') ?? '';
      if (!challenge.startsWith('Bearer')) {
        throw new CheckFailed('/mcp answered 401 without a Bearer challenge');
      }
      return `/mcp answered 401 ${await problemCode(response, '/mcp')}`;
    },
  },
];

/** Connects as Claude Code does, with the agent token as a fixed header, and asks who it is. */
function whoami(token: string): Check {
  return {
    name: 'Claude Code connects',
    async run(base) {
      const { Client, StreamableHTTPClientTransport } =
        await import('@modelcontextprotocol/client');
      const client = new Client({ name: 'troupe-smoke', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL('/mcp', base), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      try {
        await client.connect(transport);
        const result = await client.callTool({ name: 'whoami', arguments: {} });
        const output = result.structuredContent as { person?: { handle?: unknown } } | undefined;
        if (result.isError === true || output?.person === undefined) {
          throw new CheckFailed('whoami did not say whom the token acts for');
        }
        const handle = output.person.handle;
        return `whoami answered for ${typeof handle === 'string' ? `@${handle}` : 'a person with no handle yet'}`;
      } finally {
        await client.close();
      }
    },
  };
}

async function main(): Promise<void> {
  const { base, waitMs } = commandLine();
  const token = process.env.SMOKE_AGENT_TOKEN?.trim();
  const checks = token ? [...CHECKS, whoami(token)] : CHECKS;
  const report = (passed: boolean, name: string, detail: string) =>
    process.stdout.write(`${passed ? '✔' : '✘'} ${name}: ${detail}\n`);

  process.stdout.write(`Smoke test of ${base}\n`);
  try {
    report(true, 'awake', await wake(base, waitMs));
  } catch (error) {
    report(false, 'awake', error instanceof CheckFailed ? error.message : reason(error));
    process.stdout.write('Smoke test failed: the service did not answer.\n');
    process.exit(1);
  }

  let failed = 0;
  for (const check of checks) {
    try {
      report(true, check.name, await check.run(base));
    } catch (error) {
      failed += 1;
      report(false, check.name, error instanceof CheckFailed ? error.message : reason(error));
    }
  }
  const total = checks.length + 1;
  process.stdout.write(
    failed === 0
      ? `Smoke test passed: ${total} checks.\n`
      : `Smoke test failed: ${failed} of ${total} checks.\n`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

await main();
