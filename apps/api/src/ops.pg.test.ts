import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Container, createContainer } from './container.js';
import { testConfig } from './testing/config.js';
import { signedInAs } from './testing/identity.js';
import { MemoryLogger } from './testing/memory-logger.js';
import { useTestDatabase } from './testing/postgres.js';

const testDatabase = useTestDatabase();
const run = promisify(execFile);
const apiDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const USAGE =
  'Usage: pnpm ops:status [--json] | pnpm ops:retry-job <job id> | ' +
  'pnpm ops:replay-event <event id>\n';

/** Runs `pnpm ops …` as an operator would, against this file's database. */
async function ops(args: readonly string[], env: Readonly<Record<string, string | null>> = {}) {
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
      ['--import', 'tsx', 'src/ops.ts', ...args],
      { cwd: apiDirectory, env: variables, timeout: 25_000 },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

const query = async <T extends Record<string, unknown>>(statement: ReturnType<typeof sql>) =>
  (await testDatabase.database.db.execute<T>(statement)).rows;

describe('pnpm ops', () => {
  /** The API, whose project gives the rows below somewhere to belong; it runs no jobs. */
  let api: Container;
  let projectId: string;

  beforeAll(async () => {
    api = createContainer(testConfig({ DATABASE_URL: testDatabase.url }), {
      logger: new MemoryLogger(),
    });
    await api.start();
    const created = await api.app.request('/api/v1/projects', {
      method: 'POST',
      headers: { ...signedInAs(`dev-${randomUUID()}`), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Watched' }),
    });
    ({ id: projectId } = (await created.json()) as { id: string });
  });

  afterAll(async () => {
    await api.close();
  });

  it('reports a stuck webhook and a held transfer, with what to do about each', async () => {
    const [member] = await query<{ id: string; user_id: string }>(
      sql`select id, user_id from project_members where project_id = ${projectId}`,
    );
    const payoutId = randomUUID();
    await testDatabase.database.db.execute(sql`
      insert into stripe_events
        (id, endpoint, type, account, payload, created_at, received_at, status, attempts)
      values ('evt_ops_stuck', 'platform', 'checkout.session.completed', null, '{}'::jsonb,
              now() - interval '2 hours', now() - interval '2 hours', 'pending', 0)`);
    await testDatabase.database.db.execute(sql`
      insert into payouts (id, project_id, number, currency, status, statement_version, statement,
                           approved_at, paid_at, created_at, updated_at)
      values (${payoutId}, ${projectId}, 1, 'usd', 'paid', 1, '{}'::jsonb,
              now() - interval '15 days', now() - interval '15 days',
              now() - interval '15 days', now() - interval '15 days')`);
    await testDatabase.database.db.execute(sql`
      insert into transfers (id, payout_id, project_id, user_id, membership_id, amount_cents,
                             cost_repaid_cents, currency, status, reversed_cents, created_at,
                             updated_at)
      values (${randomUUID()}, ${payoutId}, ${projectId}, ${member?.user_id}, ${member?.id}, 5000,
              0, 'usd', 'held', 0, now() - interval '15 days', now() - interval '15 days')`);

    const { code, stdout, stderr } = await ops(['status']);

    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout).toContain(
      "Stripe's events waiting: 1 event, the oldest for 2 hours. Failed: 0.\n",
    );
    expect(stdout).toContain('Transfers held: 1 transfer, the oldest for 15 days. Failed: 0.\n');
    expect(stdout).toContain(
      "  Stripe's events are stuck: 1 event waiting, the oldest for 2 hours.\n" +
        '    What to do: docs/runbooks/webhook-failures.md\n',
    );
    expect(stdout).toContain(
      '  Transfers are stuck: 1 transfer held, the oldest for 15 days.\n' +
        '    What to do: docs/runbooks/stuck-transfers.md\n',
    );

    const json = await ops(['status', '--json']);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      webhooks: { pending: { count: 1 }, failed: 0 },
      transfers: { held: { count: 1 }, failed: 0 },
    });
  });

  it('lists a job that failed, runs it once more, and exits 1 for one that did not fail', async () => {
    const id = (await api.jobs.enqueue('maintenance.purge-expired', {})) ?? '';
    await testDatabase.database.db.execute(sql`
      update pgboss.job set state = 'failed', completed_on = now(),
                            output = '{"message":"The ledger was locked."}'::jsonb
      where id = ${id}`);

    const status = await ops(['status']);
    expect(status.stdout).toContain('Failed jobs, last day: 1.\n');
    expect(status.stdout).toContain(`  ${id}  maintenance.purge-expired  `);
    expect(status.stdout).toContain('The ledger was locked.\n');
    expect(status.stdout).toContain('    What to do: docs/runbooks/failed-jobs.md\n');

    expect(await ops(['retry-job', id])).toEqual({
      code: 0,
      stdout: `Job ${id} runs again as soon as a worker is free.\n`,
      stderr: '',
    });
    expect(await query(sql`select state from pgboss.job where id = ${id}`)).toEqual([
      { state: 'retry' },
    ]);
    expect(await ops(['retry-job', id])).toMatchObject({
      code: 1,
      stderr:
        `ops retry-job failed: No failed job has the id ${id}: it didn't fail, or it was ` +
        'deleted after 7 days.\n',
    });
  });

  it("replays an event to the consumers that haven't processed it, once relayed", async () => {
    const [event] = await query<{ id: string }>(
      sql`select id from outbox_events where type = 'project.created' and project_id = ${projectId}`,
    );
    const eventId = event?.id ?? '';
    expect(await ops(['replay-event', eventId])).toMatchObject({
      code: 1,
      stderr:
        "ops replay-event failed: The relay hasn't handed this event to its consumers yet. " +
        'It will.\n',
    });

    await testDatabase.database.db.execute(
      sql`update outbox_events set relayed_at = now() where id = ${eventId}`,
    );
    const replayed = await ops(['replay-event', eventId]);
    expect({ code: replayed.code, stderr: replayed.stderr }).toEqual({ code: 0, stderr: '' });
    expect(replayed.stdout).toMatch(
      new RegExp(
        `^${eventId} \\(project\\.created\\) went again to .*activity.*\\. Already processed by: none\\.\\n$`,
      ),
    );
    expect(
      await query(
        sql`select name from pgboss.job where name = 'events.activity' and data->>'eventId' = ${eventId}`,
      ),
    ).toEqual([{ name: 'events.activity' }]);

    expect(await ops(['replay-event', randomUUID()])).toMatchObject({
      code: 1,
      stderr: 'ops replay-event failed: No such event. Relayed events are deleted after 30 days.\n',
    });
  });

  it('exits 1 with its usage when the arguments are wrong, before touching the database', async () => {
    const nowhere = { DATABASE_URL: 'postgres://nobody@127.0.0.1:9/none' };
    expect(await ops([], nowhere)).toMatchObject({ code: 1, stderr: USAGE });
    expect(await ops(['status', 'now'], nowhere)).toMatchObject({ code: 1, stderr: USAGE });
    expect(await ops(['retry-job'], nowhere)).toMatchObject({ code: 1, stderr: USAGE });
    expect(await ops(['retry-job', randomUUID(), '--json'], nowhere)).toMatchObject({
      code: 1,
      stderr: USAGE,
    });
    expect(await ops(['replay-event', 'evt_1'], nowhere)).toMatchObject({
      code: 1,
      stderr: `evt_1 is not an id: ids look like 0190f1c2-….\n${USAGE}`,
    });
    const unknown = await ops(['status', '--force'], nowhere);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Unknown option '--force'");
  });

  it('refuses memory data, whose jobs and events live in the API alone', async () => {
    expect(await ops(['status'], { DATABASE_URL: null })).toMatchObject({
      code: 1,
      stderr:
        "DATA_DRIVER is memory, so jobs and events live in the API's own memory. Set DATABASE_URL.\n",
    });
  });
});
