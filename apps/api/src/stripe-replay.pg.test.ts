import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from './testing/postgres.js';

const testDatabase = useTestDatabase();
const run = promisify(execFile);
const apiDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Runs `pnpm stripe:replay …` as an operator would, against this file's database. */
async function replay(args: readonly string[], env: Readonly<Record<string, string | null>> = {}) {
  const variables: Record<string, string> = {};
  const passed = {
    PATH: process.env.PATH ?? null,
    HOME: process.env.HOME ?? null,
    TMPDIR: process.env.TMPDIR ?? null,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabase.url,
    ...env,
  };
  for (const [name, value] of Object.entries(passed)) if (value !== null) variables[name] = value;
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      ['--import', 'tsx', 'src/stripe-replay.ts', ...args],
      { cwd: apiDirectory, env: variables, timeout: 25_000 },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

describe('pnpm stripe:replay', () => {
  it('runs a stored event again, whatever its status, and exits 0', async () => {
    await testDatabase.database.db.execute(sql`
      insert into stripe_events
        (id, endpoint, type, account, payload, created_at, received_at, status, attempts,
         last_error)
      values ('evt_replay_1', 'connect', 'capability.updated', 'acct_1Ada', '{}'::jsonb, now(),
              now(), 'failed', 10, 'ledger: The ledger was locked.')`);

    const { code, stdout, stderr } = await replay(['evt_replay_1']);

    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout).toBe('evt_replay_1 (capability.updated) is ignored after 11 attempts.\n');
    const { rows } = await testDatabase.database.db.execute(
      sql`select status, attempts, last_error from stripe_events where id = 'evt_replay_1'`,
    );
    expect(rows).toEqual([
      { status: 'ignored', attempts: 11, last_error: 'ledger: The ledger was locked.' },
    ]);
  });

  it("exits 1 with the reason when it can't find the event", async () => {
    const { code, stderr } = await replay(['evt_replay_9', '--account', 'acct_1Ada']);

    expect(code).toBe(1);
    expect(stderr).toBe(
      "Replaying evt_replay_9 failed: Troupe has no event evt_replay_9, and can't ask Stripe " +
        'for it: STRIPE_SECRET_KEY is not set.\n',
    );
  });

  it('exits 1 with its usage when the arguments are wrong, before touching the database', async () => {
    const usage = 'Usage: pnpm stripe:replay <evt_…> [--account acct_…]\n';

    expect(await replay([])).toMatchObject({ code: 1, stderr: usage });
    expect(await replay(['cs_test_1'])).toMatchObject({ code: 1, stderr: usage });
    expect(await replay(['evt_1', 'evt_2'])).toMatchObject({ code: 1, stderr: usage });
    expect(await replay(['evt_1', '--account', 'cus_1'])).toMatchObject({
      code: 1,
      stderr: `--account takes a connected account's id, acct_….\n${usage}`,
    });
    const unknown = await replay(['evt_1', '--force']);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Unknown option '--force'");
  });

  it('refuses memory data, whose events live in the API alone', async () => {
    expect(await replay(['evt_1'], { DATABASE_URL: null })).toMatchObject({
      code: 1,
      stderr: "DATA_DRIVER is memory, so events live in the API's own memory. Set DATABASE_URL.\n",
    });
  });
});
