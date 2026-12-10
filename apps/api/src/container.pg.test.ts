import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createContainer } from './container.js';
import { MAX_MEMBERS } from './domain/invitations.js';
import { PostgresIdempotencyStore } from './infra/db/idempotency-store.js';
import { PgBossJobQueue } from './infra/db/job-queue.js';
import { RandomRefCodes } from './infra/random-ref-codes.js';
import { systemClock } from './infra/system-clock.js';
import type { EventConsumer } from './jobs/consumers.js';
import { markup } from './services/email/templates.js';
import type { StripeEventHandler } from './services/stripe-events.js';
import { clerkEvent, clerkUser, signedWebhook, webhookSecret } from './testing/clerk.js';
import { testConfig } from './testing/config.js';
import { RecordingEmailSender } from './testing/email.js';
import { FakeS3 } from './testing/fake-s3.js';
import { signedInAs } from './testing/identity.js';
import { MemoryLogger } from './testing/memory-logger.js';
import { FakePayments, paymentEvent } from './testing/payments.js';
import { useTestDatabase } from './testing/postgres.js';
import { SseReader } from './testing/sse.js';
import {
  stripeEventBody,
  stripeSigned,
  TEST_SECRET_KEY,
  TEST_WEBHOOK_SECRETS,
} from './testing/stripe.js';
import { AGREED_EVENTS, agreeEvenly } from './testing/terms.js';
import { recipientHashOf } from './services/email/email-service.js';

const testDatabase = useTestDatabase();

/**
 * A container's configuration here. These tests share one database, and so one rate-limit window
 * for their one address, which their requests would add up to: the limit is lifted, as
 * `request-safety.pg.test.ts` tests it on its own.
 */
function postgresConfig(env: Readonly<Record<string, string>> = {}) {
  return testConfig({ DATABASE_URL: testDatabase.url, RATE_LIMIT_PER_MINUTE: '100000', ...env });
}

describe('createContainer with Postgres', () => {
  it('registers a database readiness check and closes the pool', async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const ready = await container.app.request('/readyz');
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      status: 'ready',
      checks: [{ name: 'database', status: 'ok' }],
    });

    expect(
      await container.unitOfWork.run(() => Promise.resolve(container.unitOfWork.isActive())),
    ).toBe(true);

    await container.close();
    const closed = await container.app.request('/readyz');
    expect(closed.status).toBe(503);
    expect(await closed.json()).toEqual({
      status: 'not_ready',
      checks: [{ name: 'database', status: 'failing' }],
    });
  });

  it('creates a user in Postgres on the first signed-in request, once', async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const name = `dev-${randomUUID()}`;
    try {
      const me = () => container.app.request('/api/v1/me', { headers: signedInAs(name) });
      const [first, second] = await Promise.all([me(), me()]);
      expect(first.status).toBe(200);
      const user = (await first.json()) as { id: string; email: string };
      expect(await second.json()).toEqual(user);
      expect(user.email).toBe(`${name}@dev.troupe.localhost`);

      const rows = await testDatabase.database.db.execute<{ id: string }>(
        sql`select id from users where clerk_user_id = ${`dev_${name}`}`,
      );
      expect(rows.rows).toEqual([{ id: user.id }]);
    } finally {
      await container.close();
    }
  });

  it('applies Clerk webhooks to Postgres once each, and anonymizes deleted users', async () => {
    const secret = webhookSecret();
    const container = createContainer(
      postgresConfig({
        AUTH_MODE: 'clerk',
        CLERK_SECRET_KEY: `sk_test_${randomUUID().replaceAll('-', '')}`,
        CLERK_PUBLISHABLE_KEY: `pk_test_${randomUUID().replaceAll('-', '')}`,
        CLERK_WEBHOOK_SIGNING_SECRET: secret,
      }),
      { logger: new MemoryLogger() },
    );
    const clerkUserId = `user_${randomUUID()}`;
    const post = (payload: unknown, id?: string) => {
      const webhook = signedWebhook(secret, payload, id === undefined ? {} : { id });
      return container.app.request('/api/webhooks/clerk', {
        method: 'POST',
        headers: webhook.headers,
        body: webhook.body,
      });
    };
    const { db } = testDatabase.database;
    try {
      // Svix retries a delivery it thinks failed: both copies race, one applies.
      const id = `msg_${randomUUID()}`;
      const created = clerkEvent('user.created', clerkUser(clerkUserId));
      const statuses = await Promise.all([post(created, id), post(created, id)]);
      expect(statuses.map((response) => response.status)).toEqual([204, 204]);
      const marks = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from processed_webhooks where delivery_id = ${id}`,
      );
      expect(marks.rows).toEqual([{ count: 1 }]);
      const user = await db.execute<{ id: string; email: string; version: number }>(
        sql`select id, email, version from users where clerk_user_id = ${clerkUserId}`,
      );
      expect(user.rows).toEqual([
        { id: expect.any(String) as string, email: 'ada@example.com', version: 1 },
      ]);
      const userId = user.rows[0]?.id;

      const deleted = clerkEvent('user.deleted', { id: clerkUserId, deleted: true });
      expect((await post(deleted)).status).toBe(204);
      const after = await db.execute<{ email: string | null; deleted: boolean }>(
        sql`select email, deleted_at is not null as deleted from users where id = ${userId}`,
      );
      expect(after.rows).toEqual([{ email: null, deleted: true }]);
      const events = await db.execute<{ type: string }>(
        sql`select type from outbox_events where payload->>'userId' = ${userId}`,
      );
      expect(events.rows).toEqual([{ type: 'user.deleted' }]);
    } finally {
      await container.close();
    }
  });

  it('gives a handle to one of two creators racing for it, and a 409 to the other', async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
    const handle = `h${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const claim = (name: string) =>
      container.app.request('/api/v1/me/profile', {
        method: 'PATCH',
        headers: { ...signedInAs(name), 'Content-Type': 'application/json', 'If-Match': '"1"' },
        body: JSON.stringify({ handle }),
      });
    try {
      // Sign both in first, so the race is over the handle alone.
      const signIn = (name: string) =>
        container.app.request('/api/v1/me', { headers: signedInAs(name) });
      await Promise.all([signIn(ada), signIn(grace)]);
      const statuses = await Promise.all([claim(ada), claim(grace)]);
      expect(statuses.map((response) => response.status).sort()).toEqual([200, 409]);

      const holders = await testDatabase.database.db.execute<{ count: number }>(
        sql`select count(*)::int as count from users where handle = ${handle}`,
      );
      expect(holders.rows).toEqual([{ count: 1 }]);
    } finally {
      await container.close();
    }
  });

  it('leaves exactly one owner when two owners step down at the same moment', async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
    const call = (name: string, method: string, path: string, body?: unknown) =>
      container.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Race' });
      const { id: projectId } = (await created.json()) as { id: string };
      const { id: graceId } = (await (await call(grace, 'GET', '/api/v1/me')).json()) as {
        id: string;
      };
      // A second owner, straight into the table to keep the race short.
      await testDatabase.database.db.execute(
        sql`insert into project_members (id, project_id, user_id, role, ref_code, joined_at)
            values (${randomUUID()}, ${projectId}, ${graceId}, 'owner', 'RACE2222', now())`,
      );
      const members = (await (
        await call(ada, 'GET', `/api/v1/projects/${projectId}/members`)
      ).json()) as { items: { id: string; userId: string }[] };
      const own = (userId: string) => members.items.find((item) => item.userId === userId)!.id;
      const adaUserId = members.items.find((item) => item.userId !== graceId)!.userId;
      const stepDown = (name: string, membershipId: string) =>
        call(name, 'PATCH', `/api/v1/projects/${projectId}/members/${membershipId}`, {
          role: 'member',
        });

      // Hold both membership rows, so each step-down gets as far as its write and waits there:
      // without the project lock, both would have counted two owners by then.
      const blocker = await testDatabase.database.db.$client.connect();
      let responses: Response[];
      try {
        await blocker.query('begin');
        await blocker.query('select id from project_members where project_id = $1 for update', [
          projectId,
        ]);
        const racing = Promise.all([stepDown(ada, own(adaUserId)), stepDown(grace, own(graceId))]);
        await expect
          .poll(async () => {
            const waiting = await testDatabase.database.db.execute<{ count: number }>(
              sql`select count(*)::int as count from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            return waiting.rows[0]?.count;
          })
          .toBe(2);
        await blocker.query('commit');
        responses = await racing;
      } finally {
        blocker.release();
      }

      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      const owners = await testDatabase.database.db.execute<{ count: number }>(
        sql`select count(*)::int as count from project_members
            where project_id = ${projectId} and role = 'owner' and left_at is null`,
      );
      expect(owners.rows).toEqual([{ count: 1 }]);
    } finally {
      await container.close();
    }
  });

  it("lets only one of two invitees take a project's last place", async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const call = (name: string, method: string, path: string, body?: unknown, version?: number) =>
      container.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const signIn = async (name: string) =>
      (await (await call(name, 'GET', '/api/v1/me')).json()) as { id: string; version: number };
    try {
      // Sending an invitation queues its email job.
      await container.start();
      const ada = `dev-${randomUUID()}`;
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Last place' });
      const { id: projectId } = (await created.json()) as { id: string };
      // Fill every place but one, straight into the table.
      const fillers = Array.from({ length: MAX_MEMBERS - 2 }, () => `dev-${randomUUID()}`);
      const codes = new RandomRefCodes();
      for (const { id } of await Promise.all(fillers.map(signIn))) {
        await testDatabase.database.db.execute(
          sql`insert into project_members (id, project_id, user_id, role, ref_code, joined_at)
              values (${randomUUID()}, ${projectId}, ${id}, 'member', ${codes.next()}, now())`,
        );
      }
      // Two creators with handles, each invited.
      const invitees = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
      const invitationIds: string[] = [];
      for (const name of invitees) {
        const { version } = await signIn(name);
        const handle = `h${randomUUID().replaceAll('-', '').slice(0, 20)}`;
        const named = await call(name, 'PATCH', '/api/v1/me/profile', { handle }, version);
        expect(named.status).toBe(200);
        const invited = await call(ada, 'POST', `/api/v1/projects/${projectId}/invitations`, {
          handle,
        });
        expect(invited.status).toBe(201);
        invitationIds.push(((await invited.json()) as { id: string }).id);
      }
      const accept = (index: number) =>
        call(invitees[index]!, 'POST', `/api/v1/invitations/${invitationIds[index]!}/accept`);

      // Hold the project row, so both acceptances wait at the lock that orders them: without
      // it, both would have counted one free place.
      const blocker = await testDatabase.database.db.$client.connect();
      let responses: Response[];
      try {
        await blocker.query('begin');
        await blocker.query('select id from projects where id = $1 for update', [projectId]);
        const racing = Promise.all([accept(0), accept(1)]);
        await expect
          .poll(async () => {
            const waiting = await testDatabase.database.db.execute<{ count: number }>(
              sql`select count(*)::int as count from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            return waiting.rows[0]?.count;
          })
          .toBe(2);
        await blocker.query('commit');
        responses = await racing;
      } finally {
        blocker.release();
      }

      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      const refused = responses.find((response) => response.status === 409)!;
      expect(((await refused.json()) as { code: string }).code).toBe('project_full');
      const members = await testDatabase.database.db.execute<{ count: number }>(
        sql`select count(*)::int as count from project_members
            where project_id = ${projectId} and left_at is null`,
      );
      expect(members.rows).toEqual([{ count: MAX_MEMBERS }]);
    } finally {
      await container.close();
    }
  });

  it("lets only one of two owners fill a role's last slot (#94)", async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const call = (name: string, method: string, path: string, body?: unknown) =>
      container.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const signIn = async (name: string) =>
      ((await (await call(name, 'GET', '/api/v1/me')).json()) as { id: string }).id;
    const { db } = testDatabase.database;
    try {
      const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
      const created = await call(ada, 'POST', '/api/v1/projects', {
        title: 'Last slot',
        description: 'A short film shot across two channels.',
      });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      // Grace owns it too, straight into the table.
      await db.execute(
        sql`insert into project_members (id, project_id, user_id, role, ref_code, joined_at)
            values (${randomUUID()}, ${projectId}, ${await signIn(grace)}, 'owner',
                    ${new RandomRefCodes().next()}, now())`,
      );
      const role = await call(ada, 'POST', `${project}/roles`, {
        title: 'Editor',
        pay: { kind: 'credit' },
        videoRequired: false,
      });
      expect(role.status).toBe(201);
      const { id: roleId } = (await role.json()) as { id: string };
      const opened = await call(ada, 'POST', `${project}/page/open`);
      expect(opened.status).toBe(200);
      const { url } = (await opened.json()) as { url: string };
      const page = `/api/v1/pages/${url.slice(url.lastIndexOf('/') + 1)}`;
      // Two people apply for its one slot.
      const applicationIds: string[] = [];
      for (const name of [`dev-${randomUUID()}`, `dev-${randomUUID()}`]) {
        const applied = await call(name, 'POST', `${page}/applications`, { roleId });
        expect(applied.status).toBe(201);
        applicationIds.push(((await applied.json()) as { id: string }).id);
      }
      const accept = (owner: string, index: number) =>
        call(owner, 'POST', `${project}/applications/${applicationIds[index]!}/accept`);

      // Hold the project row, so both acceptances wait at the lock that orders them: without
      // it, both would have counted one free slot.
      const blocker = await db.$client.connect();
      let responses: Response[];
      try {
        await blocker.query('begin');
        await blocker.query('select id from projects where id = $1 for update', [projectId]);
        const racing = Promise.all([accept(ada, 0), accept(grace, 1)]);
        await expect
          .poll(async () => {
            const waiting = await db.execute<{ count: number }>(
              sql`select count(*)::int as count from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            return waiting.rows[0]?.count;
          })
          .toBe(2);
        await blocker.query('commit');
        responses = await racing;
      } finally {
        blocker.release();
      }

      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      const refused = responses.find((response) => response.status === 409)!;
      expect(((await refused.json()) as { code: string }).code).toBe('role_full');
      const picked = await db.execute<{ role: string }>(
        sql`select role from project_members
            where project_id = ${projectId} and role_id = ${roleId} and left_at is null`,
      );
      expect(picked.rows).toEqual([{ role: 'joining' }]);
      const stored = await db.execute<{ status: string }>(
        sql`select status from roles where id = ${roleId}`,
      );
      expect(stored.rows).toEqual([{ status: 'closed' }]);
      const decided = await db.execute<{ status: string }>(
        sql`select status from applications where role_id = ${roleId} order by status`,
      );
      expect(decided.rows).toEqual([{ status: 'accepted' }, { status: 'open' }]);
    } finally {
      await container.close();
    }
  });

  it('agrees on terms once, in one agreement, when the last two members accept at the same moment', async () => {
    const container = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const call = (name: string, method: string, path: string, body?: unknown) =>
      container.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const signIn = async (name: string) =>
      ((await (await call(name, 'GET', '/api/v1/me')).json()) as { id: string }).id;
    try {
      const [ada, grace, linus] = [1, 2, 3].map(() => `dev-${randomUUID()}`) as [
        string,
        string,
        string,
      ];
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Agreement' });
      const { id: projectId } = (await created.json()) as { id: string };
      const [adaId, graceId, linusId] = [
        await signIn(ada),
        await signIn(grace),
        await signIn(linus),
      ];
      // Two members, straight into the table.
      const codes = new RandomRefCodes();
      for (const userId of [graceId, linusId]) {
        await testDatabase.database.db.execute(
          sql`insert into project_members (id, project_id, user_id, role, ref_code, joined_at)
              values (${randomUUID()}, ${projectId}, ${userId}, 'member', ${codes.next()}, now())`,
        );
      }
      const base = `/api/v1/projects/${projectId}/terms/proposals`;
      const proposed = await call(grace, 'POST', base, {
        deliverables: [],
        split: [
          { userId: adaId, bps: 4_000 },
          { userId: graceId, bps: 3_000 },
          { userId: linusId, bps: 3_000 },
        ],
      });
      expect(proposed.status).toBe(201);
      const { id: proposalId } = (await proposed.json()) as { id: string };
      const accept = (name: string) => call(name, 'POST', `${base}/1/accept`);

      // Hold the project row and the proposal's, so both acceptances wait: at the project lock
      // that orders them, or without it at their acceptance's write, by which point each would
      // have seen only its own acceptance and neither would agree.
      const blocker = await testDatabase.database.db.$client.connect();
      let responses: Response[];
      try {
        await blocker.query('begin');
        await blocker.query('select id from projects where id = $1 for update', [projectId]);
        await blocker.query('select id from terms_proposals where id = $1 for update', [
          proposalId,
        ]);
        const racing = Promise.all([accept(ada), accept(linus)]);
        await expect
          .poll(async () => {
            const waiting = await testDatabase.database.db.execute<{ count: number }>(
              sql`select count(*)::int as count from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            return waiting.rows[0]?.count;
          })
          .toBe(2);
        await blocker.query('commit');
        responses = await racing;
      } finally {
        blocker.release();
      }

      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const statuses = await Promise.all(
        responses.map(async (response) => ((await response.json()) as { status: string }).status),
      );
      expect(statuses.sort()).toEqual(['accepted', 'open']);
      const agreed = await testDatabase.database.db.execute<{ count: number }>(
        sql`select count(*)::int as count from outbox_events
            where project_id = ${projectId} and type = 'terms.accepted'`,
      );
      expect(agreed.rows).toEqual([{ count: 1 }]);
      const stored = await testDatabase.database.db.execute<{ status: string }>(
        sql`select status from terms_proposals where id = ${proposalId}`,
      );
      expect(stored.rows).toEqual([{ status: 'accepted' }]);
      // And one agreement from it (#17).
      const agreements = await testDatabase.database.db.execute<{ version: number }>(
        sql`select version from agreements where project_id = ${projectId}`,
      );
      expect(agreements.rows).toEqual([{ version: 1 }]);
    } finally {
      await container.close();
    }
  });

  it('enqueues jobs from the API and runs them in the worker', async () => {
    const config = postgresConfig();
    const api = createContainer(config, { logger: new MemoryLogger() });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    try {
      const keys = new PostgresIdempotencyStore(testDatabase.database.db);
      const past = new Date(Date.now() - 60_000);
      await keys.claim({
        scope: 'user:u1',
        key: randomUUID(),
        claimId: randomUUID(),
        fingerprint: 'f',
        now: past,
        lockedUntil: past,
        expiresAt: past,
      });
      const remaining = async () => {
        const result = await testDatabase.database.db.execute<{ count: number }>(
          'select count(*)::int as count from idempotency_keys',
        );
        return result.rows[0]?.count;
      };

      await api.start();
      const id = (await api.jobs.enqueue('maintenance.purge-expired', {})) ?? '';
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await remaining()).toBe(1);

      await worker.start();
      await expect.poll(remaining, { timeout: 10_000 }).toBe(0);
      const queue = worker.jobs;
      if (!(queue instanceof PgBossJobQueue)) throw new Error('expected the pg-boss job queue');
      await expect.poll(() => queue.state('maintenance.purge-expired', id)).toBe('completed');
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });

  it('relays events recorded by the API to consumers in the worker, once each', async () => {
    const config = postgresConfig();
    const seen: string[] = [];
    const eventConsumers: EventConsumer[] = [
      {
        name: 'test-feed',
        types: '*',
        handle: (event) => {
          seen.push(event.type);
          return Promise.resolve();
        },
      },
    ];
    const api = createContainer(config, { logger: new MemoryLogger(), eventConsumers });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
      eventConsumers,
    });
    try {
      await api.start();
      const [recorded] = await api.unitOfWork.run(() =>
        api.events.record({
          type: 'task.created',
          projectId: randomUUID(),
          actor: { userId: 'user-1', via: 'web' },
          audience: { kind: 'members' },
        }),
      );
      const relayed = async () => {
        const result = await testDatabase.database.db.execute<{ relayed: boolean }>(
          sql`select relayed_at is not null as relayed from outbox_events where id = ${recorded?.id}`,
        );
        return result.rows[0]?.relayed;
      };
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await relayed()).toBe(false);

      await worker.start();
      await expect.poll(() => seen, { timeout: 15_000 }).toEqual(['task.created']);
      expect(await relayed()).toBe(true);
      const processed = await testDatabase.database.db.execute<{ consumer: string }>(
        sql`select consumer from processed_events where event_id = ${recorded?.id}`,
      );
      expect(processed.rows).toEqual([{ consumer: 'test-feed' }]);
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });

  it('streams events across instances: posted on one API, relayed by the worker, heard on another', async () => {
    const config = postgresConfig();
    const [api1, api2] = [
      createContainer(config, { logger: new MemoryLogger() }),
      createContainer(config, { logger: new MemoryLogger() }),
    ];
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    const ada = `dev-${randomUUID()}`;
    const call = (method: string, path: string, body?: unknown) =>
      api1.app.request(path, {
        method,
        headers: {
          ...signedInAs(ada),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    let reader: SseReader | undefined;
    try {
      await Promise.all([api1.start(), api2.start(), worker.start()]);
      const created = await call('POST', '/api/v1/projects', { title: 'Live' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const [general] = (
        (await (await call('GET', `${project}/channels`)).json()) as { items: { id: string }[] }
      ).items;
      // A stream starts after the last event relayed, so the worker relays creating the project
      // first: otherwise, on a busy machine, that event would be the first one the stream hears.
      await expect
        .poll(
          async () => {
            const waiting = await testDatabase.database.db.execute<{ count: number }>(
              sql`select count(*)::int as count from outbox_events
                  where project_id = ${projectId} and relayed_at is null`,
            );
            return waiting.rows[0]?.count;
          },
          { timeout: 15_000 },
        )
        .toBe(0);

      // A ticket from one instance opens a stream on another: tickets live in the database.
      const { ticket } = (await (await call('POST', '/api/v1/realtime/tickets')).json()) as {
        ticket: string;
      };
      const opened = await api2.app.request(
        `/api/v1/realtime/projects/${projectId}/stream?ticket=${ticket}`,
      );
      expect(opened.status).toBe(200);
      reader = new SseReader(opened);
      expect((await reader.next())?.event).toBe('ready');

      const posted = await call('POST', `${project}/channels/${general!.id}/messages`, {
        body: 'Heard everywhere',
      });
      const { id: messageId } = (await posted.json()) as { id: string };
      // Far sooner than a heartbeat (25 seconds): the worker's hint reached the other instance.
      const started = performance.now();
      const event = await reader.json<{ type: string; payload: { messageId: string } }>();
      expect(event).toMatchObject({ type: 'message.posted', payload: { messageId } });
      expect(performance.now() - started).toBeLessThan(15_000);
      const used = await api2.app.request(
        `/api/v1/realtime/projects/${projectId}/stream?ticket=${ticket}`,
      );
      expect(used.status).toBe(401);
    } finally {
      await reader?.cancel();
      await Promise.all([api1.close(), api2.close(), worker.close()]);
    }
  });

  it('keeps files in an S3 bucket: sent there directly, checked by the API, deleted by the worker', async () => {
    // Made up for this test alone; the fake checks every request's signature against them.
    const credentials = {
      accessKeyId: randomBytes(10).toString('hex'),
      secretAccessKey: randomBytes(30).toString('base64url'),
    };
    const bucket = 'troupe-files-test';
    const fake = await FakeS3.start({ bucket, region: 'auto', ...credentials, clock: systemClock });
    const config = postgresConfig({
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: fake.url,
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: credentials.accessKeyId,
      S3_SECRET_ACCESS_KEY: credentials.secretAccessKey,
      S3_FORCE_PATH_STYLE: 'true',
    });
    const api = createContainer(config, { logger: new MemoryLogger() });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    const call = (name: string, method: string, path: string, body?: unknown) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const vtt = new TextEncoder().encode('WEBVTT\n\n00:00.000 --> 00:02.000\nHello\n');
    try {
      await Promise.all([api.start(), worker.start()]);
      const ada = `dev-${randomUUID()}`;
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Captions' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const requested = await call(ada, 'POST', `${project}/assets/uploads`, {
        filename: 'Teaser.vtt',
        contentType: 'text/vtt',
        size: vtt.length,
      });
      const { asset, upload } = (await requested.json()) as {
        asset: { id: string };
        upload: { url: string; headers: Record<string, string> };
      };
      expect(upload.url.startsWith(`${fake.url}/${bucket}/projects/${projectId}/`)).toBe(true);

      // The browser's PUT goes to the bucket, never through the API.
      const sent = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: vtt });
      expect(sent.status).toBe(200);
      const completed = await call(ada, 'POST', `${project}/assets/${asset.id}/complete`);
      expect(await completed.json()).toMatchObject({ status: 'ready' });
      const signed = await call(ada, 'GET', `${project}/assets/${asset.id}/download`);
      const { url } = (await signed.json()) as { url: string };
      const served = await fetch(url);
      expect(served.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
      expect(served.headers.get('content-disposition')).toContain('filename="Teaser.vtt"');
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(vtt);
      // The local driver's routes are not there for a bucket.
      expect((await api.app.request('/api/v1/downloads/anything')).status).toBe(404);

      expect((await call(ada, 'DELETE', `${project}/assets/${asset.id}`)).status).toBe(204);
      const discarded = async () => {
        const result = await testDatabase.database.db.execute<{ count: number }>(
          'select count(*)::int as count from discarded_objects',
        );
        return result.rows[0]?.count;
      };
      expect(await discarded()).toBeGreaterThan(0);
      await api.jobs.enqueue('assets.clean-up', {});
      await expect.poll(() => fake.objects.size, { timeout: 10_000 }).toBe(0);
      await expect.poll(discarded, { timeout: 10_000 }).toBe(0);
    } finally {
      await Promise.all([api.close(), worker.close()]);
      await fake.stop();
    }
  });

  it("builds a project's activity feed in the worker from events the API records", async () => {
    const config = postgresConfig();
    const api = createContainer(config, { logger: new MemoryLogger() });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    const call = (name: string, method: string, path: string, body?: unknown, version?: number) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      await Promise.all([api.start(), worker.start()]);
      const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Feed' });
      const { id: projectId } = (await created.json()) as { id: string };
      const { version } = (await (await call(grace, 'GET', '/api/v1/me')).json()) as {
        version: number;
      };
      const handle = `h${randomUUID().replaceAll('-', '').slice(0, 20)}`;
      await call(grace, 'PATCH', '/api/v1/me/profile', { handle }, version);
      const invited = await call(ada, 'POST', `/api/v1/projects/${projectId}/invitations`, {
        handle,
      });
      const { id: invitationId } = (await invited.json()) as { id: string };
      await call(grace, 'POST', `/api/v1/invitations/${invitationId}/accept`);
      // Grace reads the feed once terms that name her are agreed (#94).
      await agreeEvenly(call, projectId, ada, grace);
      const feed = async (name: string) => {
        const response = await call(name, 'GET', `/api/v1/projects/${projectId}/activity`);
        const { items } = (await response.json()) as { items: { type: string }[] };
        return items.map(({ type }) => type);
      };

      await expect
        .poll(() => feed(ada), { timeout: 15_000 })
        .toEqual([
          ...AGREED_EVENTS,
          'member.joining',
          'invitation.accepted',
          'invitation.sent',
          'project.created',
        ]);
      expect(await feed(grace)).toEqual([
        ...AGREED_EVENTS,
        'member.joining',
        'invitation.accepted',
        'project.created',
      ]);
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });

  it("notifies through the worker, on the person's own stream, and reads it back from Postgres", async () => {
    const config = postgresConfig();
    const api = createContainer(config, { logger: new MemoryLogger() });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    const call = (name: string, method: string, path: string, body?: unknown, version?: number) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    let reader: SseReader | undefined;
    try {
      await Promise.all([api.start(), worker.start()]);
      const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Heard' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const { version } = (await (await call(grace, 'GET', '/api/v1/me')).json()) as {
        version: number;
      };
      const handle = `h${randomUUID().replaceAll('-', '').slice(0, 20)}`;
      await call(grace, 'PATCH', '/api/v1/me/profile', { handle }, version);

      // Grace follows her own stream: her notifications come to her alone.
      const { ticket } = (await (await call(grace, 'POST', '/api/v1/realtime/tickets')).json()) as {
        ticket: string;
      };
      const opened = await api.app.request(`/api/v1/realtime/me/stream?ticket=${ticket}`);
      expect(opened.status).toBe(200);
      reader = new SseReader(opened);
      expect((await reader.next())?.event).toBe('ready');

      const invited = await call(ada, 'POST', `${project}/invitations`, { handle });
      const { id: invitationId } = (await invited.json()) as { id: string };
      const heard = await reader.json<{ type: string; payload: Record<string, unknown> }>();
      expect(heard).toMatchObject({
        type: 'notification.created',
        payload: { notificationType: 'invitation_received', projectId },
      });

      await call(grace, 'POST', `/api/v1/invitations/${invitationId}/accept`);
      // Grace is mentioned once she is a member (#94). She proposes, so no terms wait for her.
      await agreeEvenly(call, projectId, grace, ada);
      const channels = await call(ada, 'GET', `${project}/channels`);
      const [general] = ((await channels.json()) as { items: { id: string }[] }).items;
      await call(ada, 'POST', `${project}/channels/${general!.id}/messages`, {
        body: `Welcome, @${handle}`,
      });
      const inbox = async () => {
        const response = await call(grace, 'GET', '/api/v1/me/notifications');
        const { items } = (await response.json()) as { items: { type: string }[] };
        return items.map(({ type }) => type);
      };
      await expect.poll(inbox, { timeout: 15_000 }).toEqual(['mentioned', 'invitation_received']);
      const count = async () => {
        const response = await call(grace, 'GET', '/api/v1/me/notifications/unread-count');
        return ((await response.json()) as { count: number }).count;
      };
      expect(await count()).toBe(2);
      expect((await call(grace, 'POST', '/api/v1/me/notifications/read-all')).status).toBe(204);
      expect(await count()).toBe(0);
    } finally {
      await reader?.cancel();
      await Promise.all([api.close(), worker.close()]);
    }
  });

  it("keeps agent tokens only as hashes, and ends a leaver's project token in the worker", async () => {
    // Shared, as by every instance in production: a token made on one is checked on another.
    const config = postgresConfig({ AGENT_TOKEN_PEPPER: randomBytes(32).toString('base64url') });
    const api = createContainer(config, { logger: new MemoryLogger() });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
    });
    const call = (
      name: string,
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      await Promise.all([api.start(), worker.start()]);
      const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Tokens' });
      const { id: projectId } = (await created.json()) as { id: string };
      const { version } = (await (await call(grace, 'GET', '/api/v1/me')).json()) as {
        version: number;
      };
      const handle = `h${randomUUID().replaceAll('-', '').slice(0, 20)}`;
      await call(grace, 'PATCH', '/api/v1/me/profile', { handle }, { 'If-Match': `"${version}"` });
      const invited = await call(ada, 'POST', `/api/v1/projects/${projectId}/invitations`, {
        handle,
      });
      const { id: invitationId } = (await invited.json()) as { id: string };
      expect((await call(grace, 'POST', `/api/v1/invitations/${invitationId}/accept`)).status).toBe(
        200,
      );

      const key = randomUUID();
      let issued = 0;
      const issue = async (body: Record<string, unknown>) => {
        issued += 1;
        const response = await call(grace, 'POST', '/api/v1/me/tokens', body, {
          'Idempotency-Key': `${key}-${issued}`,
        });
        expect(response.status).toBe(201);
        return (await response.json()) as { token: { id: string }; secret: string };
      };
      const limited = await issue({ name: 'For Tokens', projectId });
      const everywhere = await issue({ name: 'Everywhere' });

      // Neither a token's row nor its idempotency key holds its secret, which no response but
      // the first ever shows.
      const tokens = await testDatabase.database.db.execute<{ row: string }>(
        sql`select row_to_json(t)::text as row from agent_tokens t
            where id in (${limited.token.id}, ${everywhere.token.id})`,
      );
      const keys = await testDatabase.database.db.execute<{ row: string }>(
        sql`select row_to_json(k)::text as row from idempotency_keys k where key like ${`${key}-%`}`,
      );
      expect(tokens.rows).toHaveLength(2);
      expect(keys.rows).toHaveLength(2);
      for (const { row } of tokens.rows) expect(row).toMatch(/"secret_hash":"[0-9a-f]{64}"/);
      for (const { row } of [...tokens.rows, ...keys.rows]) {
        for (const { secret } of [limited, everywhere]) {
          expect(row).not.toContain(secret.slice('trp_'.length + 9));
        }
      }

      expect((await call(grace, 'POST', `/api/v1/projects/${projectId}/leave`)).status).toBe(204);
      const names = async () => {
        const response = await call(grace, 'GET', '/api/v1/me/tokens');
        const { items } = (await response.json()) as { items: { name: string }[] };
        return items.map(({ name }) => name);
      };
      await expect.poll(names, { timeout: 15_000 }).toEqual(['Everywhere']);
      const revoked = await testDatabase.database.db.execute<{ revoked: boolean }>(
        sql`select revoked_at is not null as revoked from agent_tokens where id = ${limited.token.id}`,
      );
      expect(revoked.rows).toEqual([{ revoked: true }]);
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });

  it('ranks tasks added or moved at the same moment one after another, under the project lock', async () => {
    const api = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const ada = `dev-${randomUUID()}`;
    const call = async (method: string, path: string, body?: unknown) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(ada),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      await api.start();
      const created = await call('POST', '/api/v1/projects', { title: 'Board' });
      const { id: projectId } = (await created.json()) as { id: string };
      const tasks = `/api/v1/projects/${projectId}/tasks`;
      const count = 8;
      const ranksIn = async (status: string) => {
        const response = await call('GET', `${tasks}?status=${status}`);
        const { items } = (await response.json()) as { items: { rank: string }[] };
        return items.map(({ rank }) => rank);
      };

      const made = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          call('POST', tasks, { title: `Task ${index}` }),
        ),
      );
      expect(made.map(({ status }) => status)).toEqual(Array.from({ length: count }, () => 201));
      const ids = await Promise.all(
        made.map(async (response) => ((await response.json()) as { id: string }).id),
      );
      const todo = await ranksIn('todo');
      expect(new Set(todo).size).toBe(count);

      // Every task to the top of the next column at once: each lands above the one before.
      const moved = await Promise.all(
        ids.map((id) =>
          call('POST', `${tasks}/${id}/move`, { status: 'in_progress', afterId: null }),
        ),
      );
      expect(moved.map(({ status }) => status)).toEqual(Array.from({ length: count }, () => 200));
      const inProgress = await ranksIn('in_progress');
      expect(new Set(inProgress).size).toBe(count);
      expect(inProgress).toEqual([...inProgress].sort());
    } finally {
      await api.close();
    }
  });

  it('ranks checklist items added or moved at the same moment one after another', async () => {
    const api = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const ada = `dev-${randomUUID()}`;
    const call = async (method: string, path: string, body?: unknown, version?: number) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(ada),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      await api.start();
      const created = await call('POST', '/api/v1/projects', { title: 'Launch party' });
      const { id: projectId } = (await created.json()) as { id: string };
      const made = await call('POST', `/api/v1/projects/${projectId}/tasks`, {
        title: 'Book the venue',
        kind: 'ops',
      });
      const task = `/api/v1/projects/${projectId}/tasks/${((await made.json()) as { id: string }).id}`;
      const count = 8;
      const checklist = async () => {
        const response = await call('GET', `${task}/ops`);
        const ops = (await response.json()) as { checklist: { id: string; rank: string }[] };
        return ops.checklist;
      };

      const added = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          call('POST', `${task}/checklist`, { text: `Step ${index}` }),
        ),
      );
      expect(added.map(({ status }) => status)).toEqual(Array.from({ length: count }, () => 201));
      const ranks = (await checklist()).map(({ rank }) => rank);
      expect(new Set(ranks).size).toBe(count);

      // Every item to the top at once: each lands above the one before.
      const ids = (await checklist()).map(({ id }) => id);
      const moved = await Promise.all(
        ids.map((id) => call('POST', `${task}/checklist/${id}/move`, { afterId: null })),
      );
      expect(moved.map(({ status }) => status)).toEqual(Array.from({ length: count }, () => 200));
      const after = (await checklist()).map(({ rank }) => rank);
      expect(new Set(after).size).toBe(count);
      expect(after).toEqual([...after].sort());

      // Setting the details twice writes one row, then replaces it.
      const details = { category: 'venue', vendor: { name: 'The Old Mill' }, budgetNote: null };
      expect((await call('PUT', `${task}/ops`, details, 1)).status).toBe(200);
      const replaced = await call('PUT', `${task}/ops`, { ...details, vendor: null }, 2);
      expect(await replaced.json()).toMatchObject({ taskVersion: 3, vendor: null });
    } finally {
      await api.close();
    }
  });

  it('opens each channel once for members opening chat at the same moment, and pages it whole', async () => {
    const api = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const ada = `dev-${randomUUID()}`;
    const call = async (method: string, path: string, body?: unknown) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(ada),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      await api.start();
      const created = await call('POST', '/api/v1/projects', { title: 'Chat' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const made = await call('POST', `${project}/tasks`, { title: 'Edit the trailer' });
      const { id: taskId } = (await made.json()) as { id: string };
      const count = 8;
      const opened = async (query: string) => {
        const responses = await Promise.all(
          Array.from({ length: count }, () => call('GET', `${project}/channels${query}`)),
        );
        expect(responses.map(({ status }) => status)).toEqual(
          Array.from({ length: count }, () => 200),
        );
        return Promise.all(
          responses.map(async (response) =>
            ((await response.json()) as { items: { id: string }[] }).items.map(({ id }) => id),
          ),
        );
      };

      // The project's channel, the lane and the task's thread: one each, however many open them.
      const lists = await opened('');
      expect(new Set(lists.map((ids) => ids.join())).size).toBe(1);
      expect(lists[0]).toHaveLength(2);
      const threads = await opened(`?taskId=${taskId}`);
      expect(new Set(threads.map((ids) => ids.join())).size).toBe(1);

      const [general] = lists[0]!;
      const messages = `${project}/channels/${general}/messages`;
      const total = 25;
      const posted = await Promise.all(
        Array.from({ length: total }, (_, index) =>
          call('POST', messages, { body: `Message ${index}` }),
        ),
      );
      expect(posted.map(({ status }) => status)).toEqual(Array.from({ length: total }, () => 201));

      // Every message once, newest first, across pages.
      const read: { id: string; createdAt: string }[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '?limit=7' : `?limit=7&cursor=${cursor}`;
        const page = (await (await call('GET', `${messages}${query}`)).json()) as {
          items: { id: string; createdAt: string }[];
          nextCursor: string | null;
        };
        read.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(new Set(read.map(({ id }) => id)).size).toBe(total);
      const times = read.map(({ createdAt }) => createdAt);
      expect(times).toEqual([...times].sort().reverse());
      const listed = (await (await call('GET', `${project}/channels`)).json()) as {
        items: { lastMessageAt: string | null }[];
      };
      expect(listed.items[0]?.lastMessageAt).toBe(times[0]);
    } finally {
      await api.close();
    }
  });

  it('keeps read state in Postgres: tabs marking a channel at once leave it on the latest', async () => {
    const api = createContainer(postgresConfig(), {
      logger: new MemoryLogger(),
    });
    const [ada, grace] = [`dev-${randomUUID()}`, `dev-${randomUUID()}`];
    const call = async (
      name: string,
      method: string,
      path: string,
      body?: unknown,
      version?: number,
    ) =>
      api.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const unread = async () =>
      (await (await call(ada, 'GET', '/api/v1/me/unread')).json()) as { unread: number };
    try {
      await api.start();
      const created = await call(ada, 'POST', '/api/v1/projects', { title: 'Reads' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const handle = `reader_${randomUUID().slice(0, 8)}`;
      const me = (await (await call(grace, 'GET', '/api/v1/me')).json()) as { version: number };
      await call(grace, 'PATCH', '/api/v1/me/profile', { handle }, me.version);
      const invited = await call(ada, 'POST', `${project}/invitations`, { handle });
      const { id: invitationId } = (await invited.json()) as { id: string };
      expect((await call(grace, 'POST', `/api/v1/invitations/${invitationId}/accept`)).ok).toBe(
        true,
      );
      await agreeEvenly(call, projectId, ada, grace);
      const listed = await call(grace, 'GET', `${project}/channels`);
      const [general] = ((await listed.json()) as { items: { id: string }[] }).items;
      const messages = `${project}/channels/${general!.id}/messages`;
      const total = 12;
      const ids: string[] = [];
      for (let index = 0; index < total; index += 1) {
        const posted = await call(grace, 'POST', messages, { body: `Take ${index}` });
        ids.push(((await posted.json()) as { id: string }).id);
      }
      expect(await unread()).toMatchObject({ unread: total });

      // A tab for each message marks the channel read up to it, all at once.
      const read = `${project}/channels/${general!.id}/read`;
      const marked = await Promise.all(
        ids.map((messageId) => call(ada, 'POST', read, { messageId })),
      );
      expect(marked.map(({ status }) => status)).toEqual(Array.from({ length: total }, () => 200));
      const newest = (await (await call(ada, 'GET', `${messages}?limit=1`)).json()) as {
        items: { id: string }[];
      };
      const stale = await call(ada, 'POST', read, { messageId: ids[0] });
      expect(((await stale.json()) as { lastReadMessageId: string }).lastReadMessageId).toBe(
        newest.items[0]?.id,
      );
      expect(await unread()).toMatchObject({ unread: 0 });
    } finally {
      await api.close();
    }
  });

  it('sends an email queued by the API from the worker, only once the unit commits', async () => {
    const config = postgresConfig();
    const sender = new RecordingEmailSender();
    const api = createContainer(config, { logger: new MemoryLogger(), emailSender: sender });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
      emailSender: sender,
    });
    const greeting = {
      name: 'greeting',
      subject: () => 'Hello',
      text: () => 'Hello there.',
      body: () => markup`<p>Hello there.</p>`,
    };
    const { db } = testDatabase.database;
    // Other tests share this database, and the worker sends what their events still owe, such as
    // reminders: count from here, and only this test's addresses.
    const ourAddresses = ['ada@example.com', 'grace@example.com'];
    const ourHashes = `{${ourAddresses.map(recipientHashOf).join(',')}}`;
    /** Send jobs for this test's emails, and any for an email that was never kept. */
    const sendJobs = async () => {
      const result = await db.execute<{ count: number }>(sql`
        select count(*)::int as count from pgboss.job j
        where j.name = 'email.send'
          and not exists (
            select 1 from emails e
            where e.id::text = j.data->>'emailId'
              and not (e.recipient_hash = any(${ourHashes}::text[])))`);
      return result.rows[0]?.count ?? 0;
    };
    const emails = async () => {
      const result = await db.execute<{ count: number }>(sql`
        select count(*)::int as count from emails
        where recipient_hash = any(${ourHashes}::text[])`);
      return result.rows[0]?.count ?? 0;
    };
    const [jobsBefore, emailsBefore] = [await sendJobs(), await emails()];
    const ours = (to: string) => ourAddresses.includes(to);
    try {
      await Promise.all([api.start(), worker.start()]);
      await expect(
        api.unitOfWork.run(async () => {
          await api.email.queue({ to: 'grace@example.com', template: greeting, data: {} });
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      const result = await api.unitOfWork.run(() =>
        api.email.queue({ to: 'ada@example.com', template: greeting, data: {} }),
      );

      await expect
        .poll(() => sender.sent.map((email) => email.to).filter(ours), { timeout: 15_000 })
        .toEqual(['ada@example.com']);
      expect(await sendJobs()).toBe(jobsBefore + 1);
      const emailId = result.queued ? result.emailId : '';
      // The job marks the email sent in the unit it sends from, which commits just after.
      await expect
        .poll(async () => {
          const stored = await db.execute<{ status: string }>(
            sql`select status from emails where id = ${emailId}`,
          );
          return stored.rows;
        })
        .toEqual([{ status: 'sent' }]);
      expect(await emails()).toBe(emailsBefore + 1);
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });

  it("stores Stripe's events in the API, once each, and runs their handlers in the worker", async () => {
    const config = postgresConfig({
      STRIPE_SECRET_KEY: TEST_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.platform,
      STRIPE_CONNECT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.connect,
    });
    const handled: string[] = [];
    const ledger: StripeEventHandler = {
      name: 'ledger',
      types: ['account.updated'],
      handle: (event) => {
        handled.push(event.id);
        return Promise.resolve();
      },
    };
    // No event consumers, so the worker records no events of its own for later tests to meet.
    const api = createContainer(config, {
      logger: new MemoryLogger(),
      payments: new FakePayments(),
      eventConsumers: [],
    });
    const worker = createContainer(config, {
      role: 'worker',
      logger: new MemoryLogger(),
      jobPollingIntervalSeconds: 0.5,
      eventConsumers: [],
      payments: new FakePayments(),
      stripeEventHandlers: [ledger],
    });
    const event = paymentEvent({
      id: `evt_pg_${randomBytes(6).toString('hex')}`,
      type: 'account.updated',
      account: 'acct_1Ada',
    });
    const body = stripeEventBody(event);
    const deliver = () =>
      api.app.request('/api/webhooks/stripe/connect', {
        method: 'POST',
        headers: stripeSigned(body, { at: new Date(), secret: TEST_WEBHOOK_SECRETS.connect }),
        body,
      });
    try {
      await api.start();
      expect((await deliver()).status).toBe(204);
      expect((await deliver()).status).toBe(204);
      const stored = () =>
        testDatabase.database.db
          .execute(
            sql`select endpoint, account, status, attempts from stripe_events where id = ${event.id}`,
          )
          .then(({ rows }) => rows);
      // The API stores it and enqueues its job, once; it runs no handlers.
      expect(await stored()).toEqual([
        { endpoint: 'connect', account: 'acct_1Ada', status: 'pending', attempts: 0 },
      ]);

      await worker.start();
      await expect
        .poll(stored, { timeout: 10_000 })
        .toEqual([{ endpoint: 'connect', account: 'acct_1Ada', status: 'processed', attempts: 1 }]);
      expect(handled).toEqual([event.id]);
    } finally {
      await Promise.all([api.close(), worker.close()]);
    }
  });
});
