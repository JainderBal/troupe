import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createBriefWriter,
  createContainer,
  createEmailSender,
  createIdentityProvider,
  createIdentityWebhooks,
  createPayments,
  createPaymentWebhooks,
  httpSettings,
  runsJobs,
} from './container.js';
import type { PaymentEndpoint } from './ports/payments.js';
import { ClaudeBriefWriter } from './infra/claude-brief-writer.js';
import { ClerkIdentityProvider } from './infra/clerk-identity.js';
import { ClerkWebhookReceiver } from './infra/clerk-webhooks.js';
import { ConsoleEmailSender } from './infra/console-email.js';
import { DevIdentityProvider } from './infra/dev-identity.js';
import { MemoryJobQueue } from './infra/memory-job-queue.js';
import { startHttpServer } from './http/server.js';
import { ResendEmailSender } from './infra/resend-email.js';
import { SentryReporter } from './infra/sentry.js';
import { OtelTelemetry } from './infra/telemetry.js';
import { NO_ERROR_REPORTER } from './ports/error-reporter.js';
import { NO_TELEMETRY } from './ports/telemetry.js';
import { StripePayments } from './infra/stripe.js';
import { TemplateBriefWriter } from './infra/template-brief-writer.js';
import { MemoryUnitOfWork } from './repositories/memory/unit-of-work.js';
import { MemoryStore } from './repositories/memory/store.js';
import { paymentMetadata } from './domain/ledger.js';
import { markup } from './services/email/templates.js';
import { clerkEvent, clerkUser, signedWebhook, webhookSecret } from './testing/clerk.js';
import { testConfig } from './testing/config.js';
import { RecordingEmailSender } from './testing/email.js';
import { FixedClock } from './testing/fixed-clock.js';
import { signedInAs } from './testing/identity.js';
import { MemoryLogger } from './testing/memory-logger.js';
import { FakePayments, paymentEvent } from './testing/payments.js';
import { SequentialIds } from './testing/sequential-ids.js';
import { SseReader } from './testing/sse.js';
import {
  stripeEventBody,
  stripeSigned,
  TEST_SECRET_KEY,
  TEST_WEBHOOK_SECRETS,
} from './testing/stripe.js';
import { AGREED_EVENTS, agreeEvenly } from './testing/terms.js';

describe('createContainer', () => {
  it('wires the system clock, UUIDv7 ids and the pino logger by default', () => {
    const container = createContainer(testConfig());
    expect(Math.abs(container.clock.now().getTime() - Date.now())).toBeLessThan(1000);
    expect(container.ids.next()).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof container.logger.child({}).info).toBe('function');
  });

  it('accepts test doubles', () => {
    const clock = new FixedClock('2026-03-01T09:00:00.000Z');
    const container = createContainer(testConfig(), { clock, ids: new SequentialIds() });
    expect(container.clock.now().toISOString()).toBe('2026-03-01T09:00:00.000Z');
    clock.advance({ days: 1, hours: 2, minutes: 3, seconds: 4, ms: 5 });
    expect(container.clock.now().toISOString()).toBe('2026-03-02T11:03:04.005Z');
    clock.set('2027-01-01T00:00:00.000Z');
    expect(container.clock.now().getUTCFullYear()).toBe(2027);
    expect(container.ids.next()).toBe('00000000-0000-7000-8000-000000000001');
    expect(container.ids.next()).toBe('00000000-0000-7000-8000-000000000002');
  });

  it('traces and reports nothing without OTLP or Sentry settings, and both with them (#59)', async () => {
    const quiet = createContainer(testConfig(), { logger: new MemoryLogger() });
    expect(quiet.telemetry).toBe(NO_TELEMETRY);
    expect(quiet.errors).toBe(NO_ERROR_REPORTER);
    await quiet.close();

    // Port 9 discards: nothing listens there, so nothing is sent anywhere.
    const watched = createContainer(
      testConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
        SENTRY_DSN: 'http://public@127.0.0.1:9/1',
      }),
      { logger: new MemoryLogger() },
    );
    expect(watched.telemetry).toBeInstanceOf(OtelTelemetry);
    expect(watched.errors).toBeInstanceOf(SentryReporter);
    await watched.close();
  });

  it('builds an app that answers health, readiness and meta requests', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
    const health = await container.app.request('/healthz');
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(await health.json()).toEqual({ status: 'ok' });

    const ready = await container.app.request('/readyz');
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready', checks: [] });

    expect((await container.app.request('/api/v1/meta')).status).toBe(200);

    container.readiness.markShuttingDown();
    const stopping = await container.app.request('/readyz');
    expect(stopping.status).toBe(503);
    expect(await stopping.json()).toEqual({ status: 'shutting_down', checks: [] });

    await container.close();
    await container.close();
  });

  it('runs jobs in the API process with memory data, once started', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
    expect(container.role).toBe('api');
    const queue = container.jobs;
    if (!(queue instanceof MemoryJobQueue)) throw new Error('expected the memory job queue');
    expect(queue.schedules.size).toBe(0);

    await container.start();
    await container.start();
    expect(queue.schedules).toEqual(
      new Map([
        ['maintenance.purge-expired', { cron: '*/10 * * * *', payload: {} }],
        ['invitations.expire', { cron: '*/15 * * * *', payload: {} }],
        ['assets.clean-up', { cron: '*/15 * * * *', payload: {} }],
        ['brief.sweep', { cron: '*/15 * * * *', payload: {} }],
        ['release.remind', { cron: '*/15 * * * *', payload: {} }],
        ['ledger.reconcile', { cron: '23 4 * * *', payload: {} }],
        ['campaign.sweep', { cron: '*/5 * * * *', payload: {} }],
        ['project.ship-by-sweep', { cron: '17 * * * *', payload: {} }],
        ['contribution.sweep', { cron: '41 * * * *', payload: {} }],
        ['cost.sweep', { cron: '53 * * * *', payload: {} }],
        ['payout.sweep', { cron: '47 * * * *', payload: {} }],
        ['settle-up.remind', { cron: '7 * * * *', payload: {} }],
        ['ops.watch', { cron: '*/5 * * * *', payload: {} }],
        ['ops.money-check', { cron: '7 5 * * *', payload: {} }],
      ]),
    );
    await queue.enqueue('maintenance.purge-expired', {});
    expect(await queue.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
    await container.close();
  });

  it('relays committed events to consumers in the API process with memory data', async () => {
    const seen: string[] = [];
    const container = createContainer(testConfig(), {
      logger: new MemoryLogger(),
      eventConsumers: [
        {
          name: 'test-feed',
          types: ['task.created'],
          handle: (event) => {
            seen.push(event.type);
            return Promise.resolve();
          },
        },
      ],
    });
    await container.start();
    const event = (type: string) => ({
      type,
      projectId: '00000000-0000-7000-8000-0000000000aa',
      actor: { userId: 'user-1', via: 'web' } as const,
      audience: { kind: 'members' } as const,
    });
    await container.unitOfWork.run(() =>
      container.events.record(event('task.created'), event('task.deleted')),
    );
    await expect(
      container.unitOfWork.run(async () => {
        await container.events.record(event('task.created'));
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');

    await expect.poll(() => seen, { timeout: 5_000 }).toEqual(['task.created']);
    await container.close();
  });

  it("turns a project's events into its activity feed in the API process with memory data", async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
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
    await container.start();
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Feed' });
      const { id: projectId } = (await created.json()) as { id: string };
      const { version } = (await (await call('grace', 'GET', '/api/v1/me')).json()) as {
        version: number;
      };
      await call('grace', 'PATCH', '/api/v1/me/profile', { handle: 'grace_feed' }, version);
      const invited = await call('ada', 'POST', `/api/v1/projects/${projectId}/invitations`, {
        handle: 'grace_feed',
      });
      const { id: invitationId } = (await invited.json()) as { id: string };
      await call('grace', 'POST', `/api/v1/invitations/${invitationId}/accept`);
      const activity = `/api/v1/projects/${projectId}/activity`;
      const feed = async (name: string) => {
        const { items } = (await (await call(name, 'GET', activity)).json()) as {
          items: { type: string }[];
        };
        return items.map(({ type }) => type);
      };

      await expect
        .poll(() => feed('ada'), { timeout: 2_000 })
        .toEqual(['member.joining', 'invitation.accepted', 'invitation.sent', 'project.created']);
      // Grace reads the feed once the terms that name her are agreed (#94).
      expect((await call('grace', 'GET', activity)).status).toBe(403);
      await agreeEvenly(call, projectId, 'ada', 'grace');
      await expect
        .poll(() => feed('grace'), { timeout: 2_000 })
        .toEqual([...AGREED_EVENTS, 'member.joining', 'invitation.accepted', 'project.created']);
    } finally {
      await container.close();
    }
  });

  it('runs the board through the API with memory data, and unassigns a member who leaves', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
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
    await container.start();
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Board' });
      const { id: projectId } = (await created.json()) as { id: string };
      const me = (await (await call('grace', 'GET', '/api/v1/me')).json()) as {
        id: string;
        version: number;
      };
      await call('grace', 'PATCH', '/api/v1/me/profile', { handle: 'grace_board' }, me.version);
      const invited = await call('ada', 'POST', `/api/v1/projects/${projectId}/invitations`, {
        handle: 'grace_board',
      });
      const { id: invitationId } = (await invited.json()) as { id: string };
      await call('grace', 'POST', `/api/v1/invitations/${invitationId}/accept`);
      await agreeEvenly(call, projectId, 'ada', 'grace');

      const tasks = `/api/v1/projects/${projectId}/tasks`;
      const made = await call('ada', 'POST', tasks, { title: 'Cut', assigneeId: me.id });
      expect(made.status).toBe(201);
      const { id: taskId } = (await made.json()) as { id: string };
      const moved = await call('grace', 'POST', `${tasks}/${taskId}/move`, {
        status: 'in_progress',
        afterId: null,
      });
      expect(moved.status).toBe(200);
      const mine = (await (await call('grace', 'GET', '/api/v1/me/tasks')).json()) as {
        items: { task: { id: string } }[];
      };
      expect(mine.items.map(({ task }) => task.id)).toEqual([taskId]);

      expect((await call('grace', 'POST', `/api/v1/projects/${projectId}/leave`)).status).toBe(204);
      expect(await (await call('ada', 'GET', `${tasks}/${taskId}`)).json()).toMatchObject({
        assigneeId: null,
        status: 'in_progress',
        version: 3,
      });
      const feed = async () => {
        const response = await call('ada', 'GET', `/api/v1/projects/${projectId}/activity`);
        const { items } = (await response.json()) as { items: { type: string }[] };
        return items.map(({ type }) => type);
      };
      await expect
        .poll(feed, { timeout: 5_000 })
        .toEqual([
          'member.left',
          'task.updated',
          'task.moved',
          'task.created',
          ...AGREED_EVENTS,
          'member.joining',
          'invitation.accepted',
          'invitation.sent',
          'project.created',
        ]);
    } finally {
      await container.close();
    }
  });

  it('runs an ops task through the API with memory data, keeping item moves out of the feed', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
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
    await container.start();
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Launch party' });
      const { id: projectId } = (await created.json()) as { id: string };
      const me = (await (await call('grace', 'GET', '/api/v1/me')).json()) as {
        id: string;
        version: number;
      };
      await call('grace', 'PATCH', '/api/v1/me/profile', { handle: 'grace_ops' }, me.version);
      const invited = await call('ada', 'POST', `/api/v1/projects/${projectId}/invitations`, {
        handle: 'grace_ops',
      });
      const { id: invitationId } = (await invited.json()) as { id: string };
      await call('grace', 'POST', `/api/v1/invitations/${invitationId}/accept`);
      await agreeEvenly(call, projectId, 'ada', 'grace');

      const made = await call('ada', 'POST', `/api/v1/projects/${projectId}/tasks`, {
        title: 'Book the venue',
        kind: 'ops',
      });
      const task = `/api/v1/projects/${projectId}/tasks/${((await made.json()) as { id: string }).id}`;
      const set = await call(
        'ada',
        'PUT',
        `${task}/ops`,
        { category: 'venue', vendor: { name: 'The Old Mill' }, budgetNote: null },
        1,
      );
      expect(set.status).toBe(200);
      const add = async (text: string, assigneeId?: string) => {
        const response = await call('ada', 'POST', `${task}/checklist`, { text, assigneeId });
        expect(response.status).toBe(201);
        return (await response.json()) as { id: string; version: number };
      };
      const visit = await add('Visit the venue');
      const sign = await add('Sign the contract', me.id);
      const checked = await call(
        'grace',
        'PATCH',
        `${task}/checklist/${sign.id}`,
        { done: true },
        1,
      );
      expect(checked.status).toBe(200);
      const moved = await call('ada', 'POST', `${task}/checklist/${visit.id}/move`, {
        afterId: sign.id,
      });
      expect(moved.status).toBe(200);

      expect((await call('grace', 'POST', `/api/v1/projects/${projectId}/leave`)).status).toBe(204);
      const ops = (await (await call('ada', 'GET', `${task}/ops`)).json()) as {
        category: string;
        checklist: { text: string; done: boolean; assigneeId: string | null }[];
      };
      expect(ops).toMatchObject({
        category: 'venue',
        checklist: [
          { text: 'Sign the contract', done: true, assigneeId: null },
          { text: 'Visit the venue', done: false, assigneeId: null },
        ],
      });
      const feed = async () => {
        const response = await call('ada', 'GET', `/api/v1/projects/${projectId}/activity`);
        const { items } = (await response.json()) as { items: { type: string }[] };
        return items.map(({ type }) => type);
      };
      await expect
        .poll(feed, { timeout: 5_000 })
        .toEqual([
          'member.left',
          'checklist.item_changed',
          'checklist.item_checked',
          'checklist.item_added',
          'checklist.item_added',
          'task.ops_changed',
          'task.created',
          ...AGREED_EVENTS,
          'member.joining',
          'invitation.accepted',
          'invitation.sent',
          'project.created',
        ]);
    } finally {
      await container.close();
    }
  });

  it('runs chat through the API with memory data: lanes stay private, chat stays out of the feed', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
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
    await container.start();
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Spring launch' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const me = (await (await call('grace', 'GET', '/api/v1/me')).json()) as {
        id: string;
        version: number;
      };
      await call('grace', 'PATCH', '/api/v1/me/profile', { handle: 'grace_chat' }, me.version);
      const invited = await call('ada', 'POST', `${project}/invitations`, { handle: 'grace_chat' });
      const { id: invitationId } = (await invited.json()) as { id: string };
      await call('grace', 'POST', `/api/v1/invitations/${invitationId}/accept`);
      await agreeEvenly(call, projectId, 'ada', 'grace');

      type Channel = { id: string; kind: string };
      const channels = async (name: string) =>
        ((await (await call(name, 'GET', `${project}/channels`)).json()) as { items: Channel[] })
          .items;
      const [general, lane] = await channels('grace');
      expect([general?.kind, lane?.kind]).toEqual(['project', 'lane']);
      const messages = (channel: Channel) => `${project}/channels/${channel.id}/messages`;

      expect(
        (await call('grace', 'POST', messages(lane!), { body: 'Trim the intro' })).status,
      ).toBe(201);
      const peek = await call('ada', 'GET', messages(lane!));
      expect(peek.status).toBe(404);
      expect(((await peek.json()) as { code: string }).code).toBe('channel_not_found');

      const posted = await call('ada', 'POST', messages(general!), {
        body: 'Cut 2 is up, @grace_chat. Not @nobody.',
      });
      expect(await posted.json()).toMatchObject({ mentions: [me.id] });
      const offTopic = await call('grace', 'POST', messages(general!), { body: 'Off topic' });
      const { id: offTopicId } = (await offTopic.json()) as { id: string };
      expect((await call('ada', 'DELETE', `${messages(general!)}/${offTopicId}`)).status).toBe(204);
      const read = await call('grace', 'GET', messages(general!));
      const { items } = (await read.json()) as { items: { body: string | null }[] };
      expect(items.map(({ body }) => body)).toEqual([
        null,
        'Cut 2 is up, @grace_chat. Not @nobody.',
      ]);

      // A task created after the chat: once it is in the feed, the chat before it was relayed.
      // Only owners see invitations.
      await call('ada', 'POST', `${project}/tasks`, { title: 'Edit the trailer' });
      for (const [name, invitations] of [
        ['ada', ['invitation.accepted', 'invitation.sent']],
        ['grace', ['invitation.accepted']],
      ] as const) {
        const feed = async () => {
          const response = await call(name, 'GET', `${project}/activity`);
          const { items: entries } = (await response.json()) as { items: { type: string }[] };
          return entries.map(({ type }) => type);
        };
        await expect
          .poll(feed, { timeout: 2_000 })
          .toEqual([
            'task.created',
            ...AGREED_EVENTS,
            'member.joining',
            ...invitations,
            'project.created',
          ]);
      }
    } finally {
      await container.close();
    }
  });

  it('keeps read state through the API with memory data: unread falls as members read, never back', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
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
    const handle = async (name: string) => {
      const me = (await (await call(name, 'GET', '/api/v1/me')).json()) as { version: number };
      await call(name, 'PATCH', '/api/v1/me/profile', { handle: `${name}_reads` }, me.version);
    };
    const unread = async (name: string) =>
      (await (await call(name, 'GET', '/api/v1/me/unread')).json()) as {
        unread: number;
        mentions: number;
      };
    await container.start();
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Spring launch' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      await handle('ada');
      await handle('grace');
      const invited = await call('ada', 'POST', `${project}/invitations`, {
        handle: 'grace_reads',
      });
      const { id: invitationId } = (await invited.json()) as { id: string };
      await call('grace', 'POST', `/api/v1/invitations/${invitationId}/accept`);
      await agreeEvenly(call, projectId, 'ada', 'grace');
      const listed = await call('grace', 'GET', `${project}/channels`);
      const [general, lane] = ((await listed.json()) as { items: { id: string }[] }).items;
      const say = async (name: string, channelId: string, body: string) => {
        const response = await call(name, 'POST', `${project}/channels/${channelId}/messages`, {
          body,
        });
        return ((await response.json()) as { id: string }).id;
      };

      const first = await say('grace', general!.id, 'Cut 2 is up');
      await say('grace', general!.id, 'Over to you, @ada_reads');
      await say('grace', lane!.id, 'Note to self');
      expect(await unread('ada')).toMatchObject({ unread: 2, mentions: 1 });
      expect(await unread('grace')).toMatchObject({ unread: 0, mentions: 0 });

      const read = await call('ada', 'POST', `${project}/channels/${general!.id}/read`);
      expect(read.status).toBe(200);
      expect(await unread('ada')).toEqual({ unread: 0, mentions: 0, projects: [] });
      await say('grace', general!.id, 'One more thing');
      expect(await unread('ada')).toMatchObject({ unread: 1 });
      // A tab left open on the first message does not unread the rest.
      await call('ada', 'POST', `${project}/channels/${general!.id}/read`, { messageId: first });
      expect(await unread('ada')).toMatchObject({ unread: 1 });
      expect((await call('ada', 'POST', `${project}/channels/read`)).status).toBe(204);
      expect(await unread('ada')).toMatchObject({ unread: 0 });
      // Grace's lane is hers alone, to read and to mark.
      const peek = await call('ada', 'POST', `${project}/channels/${lane!.id}/read`);
      expect(peek.status).toBe(404);
    } finally {
      await container.close();
    }
  });

  it('keeps files on disk with the local driver, through its own URLs, until the cleanup job', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'troupe-files-'));
    const container = createContainer(testConfig({ STORAGE_LOCAL_DIR: dir }), {
      logger: new MemoryLogger(),
    });
    const call = (name: string, method: string, url: string, body?: unknown) =>
      container.app.request(url, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const pdf = new TextEncoder().encode('%PDF-1.7\n% Treatment, draft 2\n');
    await container.start();
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Spring launch' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const requested = await call('ada', 'POST', `${project}/assets/uploads`, {
        filename: 'Treatment.pdf',
        size: pdf.length,
      });
      const { asset, upload } = (await requested.json()) as {
        asset: { id: string };
        upload: { url: string; headers: Record<string, string> };
      };
      expect(upload.url.startsWith('http://localhost:4000/api/v1/uploads/')).toBe(true);
      const sent = await container.app.request(new URL(upload.url).pathname, {
        method: 'PUT',
        headers: { ...upload.headers, 'Content-Length': String(pdf.length) },
        body: pdf,
      });
      expect(sent.status).toBe(204);
      const completed = await call('ada', 'POST', `${project}/assets/${asset.id}/complete`);
      expect(await completed.json()).toMatchObject({ status: 'ready' });

      const signed = await call('ada', 'GET', `${project}/assets/${asset.id}/download`);
      const { url } = (await signed.json()) as { url: string };
      const served = await container.app.request(new URL(url).pathname);
      expect(served.headers.get('content-disposition')).toContain('filename="Treatment.pdf"');
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(pdf);
      const folder = path.join(dir, 'projects', projectId, 'assets');
      expect(await readdir(folder)).toEqual([asset.id, `${asset.id}.meta.json`]);

      expect((await call('ada', 'DELETE', `${project}/assets/${asset.id}`)).status).toBe(204);
      const queue = container.jobs;
      if (!(queue instanceof MemoryJobQueue)) throw new Error('expected the memory job queue');
      await queue.enqueue('assets.clean-up', {});
      // The feed's and other consumers' jobs run too.
      expect(await queue.drain()).toMatchObject({ failed: 0 });
      expect(await readdir(folder)).toEqual([]);
    } finally {
      await container.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('streams events live over a real server with memory data, and ends streams to shut down', async () => {
    const logger = new MemoryLogger();
    const container = createContainer(testConfig(), { logger });
    const call = (name: string, method: string, path: string, body?: unknown) =>
      container.app.request(path, {
        method,
        headers: {
          ...signedInAs(name),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    await container.start();
    const server = await startHttpServer({
      fetch: container.app.fetch,
      port: 0,
      hostname: '127.0.0.1',
      logger,
      shutdownTimeoutMs: 20_000,
    });
    try {
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Spring launch' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;
      const [general] = (
        (await (await call('ada', 'GET', `${project}/channels`)).json()) as {
          items: { id: string }[];
        }
      ).items;
      const open = async (path: string, signal?: AbortSignal) => {
        const issued = await call('ada', 'POST', '/api/v1/realtime/tickets');
        const { ticket } = (await issued.json()) as { ticket: string };
        const url = `http://127.0.0.1:${server.port}${path}?ticket=${ticket}`;
        const response = await fetch(url, { signal });
        expect(response.status).toBe(200);
        const reader = new SseReader(response);
        expect((await reader.next())?.event).toBe('ready');
        return reader;
      };

      const following = await open(`/api/v1/realtime/projects/${projectId}/stream`);
      // The API relays memory data itself: posting is enough for the stream to hear of it.
      await call('ada', 'POST', `${project}/channels/${general!.id}/messages`, { body: 'Live' });
      expect(await following.json<{ type: string }>()).toMatchObject({ type: 'message.posted' });

      const leaving = new AbortController();
      await open('/api/v1/realtime/me/stream', leaving.signal);
      expect(container.realtime.openStreams).toBe(2);
      leaving.abort();
      await expect.poll(() => container.realtime.openStreams).toBe(1);

      const started = performance.now();
      container.realtime.endAll();
      expect(await following.json<{ reason: string }>('closed')).toMatchObject({
        reason: 'shutdown',
      });
      expect(await following.next()).toBeNull();
      await server.shutdown();
      expect(performance.now() - started).toBeLessThan(10_000);
    } finally {
      await server.shutdown();
      await container.close();
    }
  });

  it('runs jobs in the worker, and in the API with memory data or RUN_WORKER', () => {
    const memory = testConfig();
    const postgres = testConfig({ DATABASE_URL: 'postgres://localhost:5432/troupe' });
    const combined = testConfig({
      DATABASE_URL: 'postgres://localhost:5432/troupe',
      RUN_WORKER: 'true',
    });
    expect(runsJobs(memory, 'api')).toBe(true);
    expect(runsJobs(memory, 'worker')).toBe(true);
    expect(runsJobs(postgres, 'api')).toBe(false);
    expect(runsJobs(postgres, 'worker')).toBe(true);
    expect(runsJobs(combined, 'api')).toBe(true);
    expect(runsJobs(combined, 'worker')).toBe(true);
    // A script, such as stripe:replay, only enqueues.
    for (const config of [memory, postgres, combined])
      expect(runsJobs(config, 'script')).toBe(false);
  });

  it('derives HTTP settings from the configuration', () => {
    const config = testConfig({
      WEB_ORIGIN: 'https://app.troupe.test, https://preview.troupe.test',
      TRUST_PROXY: 'true',
      RATE_LIMIT_PER_MINUTE: '120',
      AGENT_RATE_LIMIT_PER_MINUTE: '30',
      HTTP_BODY_LIMIT_BYTES: '2048',
      REQUEST_TIMEOUT_MS: '5000',
    });
    expect(httpSettings(config)).toEqual({
      devRoutes: true,
      signIn: { mode: 'dev' },
      webOrigins: ['https://app.troupe.test', 'https://preview.troupe.test'],
      bodyLimitBytes: 2048,
      requestTimeoutMs: 5_000,
      trustedProxies: 1,
      rateLimit: { limit: 120, windowMs: 60_000 },
      lookupRateLimit: { limit: 60, windowMs: 60_000 },
      pageRateLimit: { limit: 60, windowMs: 60_000 },
      pledgeRateLimit: { limit: 10, windowMs: 60 * 60_000 },
      purchaseRateLimit: { limit: 20, windowMs: 60 * 60_000 },
      exportRateLimit: { limit: 3, windowMs: 24 * 60 * 60_000 },
      privacyRateLimit: { limit: 5, windowMs: 60 * 60_000 },
      agentRateLimit: { limit: 30, windowMs: 60_000 },
      idempotency: { ttlMs: 86_400_000, leaseMs: 60_000 },
    });
  });

  it('serves development routes everywhere but production', () => {
    expect(httpSettings({ ...testConfig(), env: 'production' }).devRoutes).toBe(false);
    expect(httpSettings({ ...testConfig(), env: 'development' }).devRoutes).toBe(true);
  });

  it('signs requests in with Clerk when configured, and with X-Dev-User otherwise', () => {
    expect(createIdentityProvider(testConfig())).toBeInstanceOf(DevIdentityProvider);
    expect(httpSettings(testConfig()).signIn).toEqual({ mode: 'dev' });

    const publishableKey = `pk_test_${randomUUID().replaceAll('-', '')}`;
    const clerk = testConfig({
      AUTH_MODE: 'clerk',
      CLERK_SECRET_KEY: `sk_test_${randomUUID().replaceAll('-', '')}`,
      CLERK_PUBLISHABLE_KEY: publishableKey,
    });
    expect(createIdentityProvider(clerk)).toBeInstanceOf(ClerkIdentityProvider);
    // Meta tells the web app Clerk's publishable key, and never the secret key (#155).
    expect(httpSettings(clerk).signIn).toEqual({ mode: 'clerk', publishableKey });
  });

  it('receives Clerk webhooks only in Clerk mode with a signing secret', () => {
    const clerk = {
      AUTH_MODE: 'clerk',
      CLERK_SECRET_KEY: `sk_test_${randomUUID().replaceAll('-', '')}`,
      CLERK_PUBLISHABLE_KEY: `pk_test_${randomUUID().replaceAll('-', '')}`,
    };
    expect(createIdentityWebhooks(testConfig())).toBeNull();
    expect(createIdentityWebhooks(testConfig(clerk))).toBeNull();
    expect(
      createIdentityWebhooks(
        testConfig({ ...clerk, CLERK_WEBHOOK_SIGNING_SECRET: webhookSecret() }),
      ),
    ).toBeInstanceOf(ClerkWebhookReceiver);
  });

  it('applies signed Clerk webhooks and refuses forged ones', async () => {
    const secret = webhookSecret();
    const config = testConfig({
      AUTH_MODE: 'clerk',
      CLERK_SECRET_KEY: `sk_test_${randomUUID().replaceAll('-', '')}`,
      CLERK_PUBLISHABLE_KEY: `pk_test_${randomUUID().replaceAll('-', '')}`,
      CLERK_WEBHOOK_SIGNING_SECRET: secret,
    });
    const container = createContainer(config, { logger: new MemoryLogger() });
    const post = (webhook: { headers: Record<string, string>; body: string }) =>
      container.app.request('/api/webhooks/clerk', {
        method: 'POST',
        headers: webhook.headers,
        body: webhook.body,
      });
    try {
      const event = clerkEvent('user.created', clerkUser('user_ada'));
      expect((await post(signedWebhook(secret, event))).status).toBe(204);
      expect((await post(signedWebhook(webhookSecret(), event))).status).toBe(400);
    } finally {
      await container.close();
    }
  });

  it('warns that Clerk webhooks are refused without a signing secret', async () => {
    const logger = new MemoryLogger();
    const config = testConfig({
      AUTH_MODE: 'clerk',
      CLERK_SECRET_KEY: `sk_test_${randomUUID().replaceAll('-', '')}`,
      CLERK_PUBLISHABLE_KEY: `pk_test_${randomUUID().replaceAll('-', '')}`,
    });
    const container = createContainer(config, { logger });
    try {
      expect(logger.entries.map((entry) => entry.message)).toContain(
        'Clerk webhooks are refused until CLERK_WEBHOOK_SIGNING_SECRET is set',
      );
    } finally {
      await container.close();
    }
  });

  it('provisions a development user on the first signed-in request', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
    try {
      const response = await container.app.request('/api/v1/me', { headers: signedInAs('ada') });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        email: 'ada@dev.troupe.localhost',
        emailVerified: true,
        displayName: 'ada',
      });
      expect((await container.app.request('/api/v1/me')).status).toBe(401);
    } finally {
      await container.close();
    }
  });

  it('calls Stripe only with a key, and takes its webhooks only with their secrets', async () => {
    const at = new Date();
    const event = paymentEvent();
    const body = stripeEventBody(event);
    const receive = (env: Record<string, string>, endpoint: PaymentEndpoint) =>
      createPaymentWebhooks(testConfig(env)).receive(
        endpoint,
        stripeSigned(body, { at, secret: TEST_WEBHOOK_SECRETS[endpoint] }),
        body,
        at,
      );
    const secrets = {
      STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.platform,
      STRIPE_CONNECT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.connect,
    };

    expect(createPayments(testConfig())).toBeNull();
    expect(createPayments(testConfig({ STRIPE_SECRET_KEY: TEST_SECRET_KEY }))).toBeInstanceOf(
      StripePayments,
    );
    // Without a key, Stripe is off, and the secrets alone take nothing.
    expect(await receive(secrets, 'platform')).toEqual({ ok: false, reason: 'unconfigured' });
    expect(await receive({ STRIPE_SECRET_KEY: TEST_SECRET_KEY }, 'platform')).toEqual({
      ok: false,
      reason: 'unconfigured',
    });
    expect(await receive({ STRIPE_SECRET_KEY: TEST_SECRET_KEY, ...secrets }, 'platform')).toEqual({
      ok: true,
      event,
    });
  });

  it('warns at start about a Stripe webhook endpoint with no secret', async () => {
    const stripeWarnings = async (env: Record<string, string>) => {
      const logger = new MemoryLogger();
      await createContainer(testConfig(env), { logger }).close();
      return logger.entries
        .filter((entry) => entry.level === 'warn' && entry.message.startsWith('STRIPE_'))
        .map((entry) => entry.message);
    };

    expect(await stripeWarnings({})).toEqual([]);
    expect(await stripeWarnings({ STRIPE_SECRET_KEY: TEST_SECRET_KEY })).toEqual([
      'STRIPE_WEBHOOK_SECRET is not set: /api/webhooks/stripe refuses every event',
      'STRIPE_CONNECT_WEBHOOK_SECRET is not set: /api/webhooks/stripe/connect refuses every event',
    ]);
    expect(
      await stripeWarnings({
        STRIPE_SECRET_KEY: TEST_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.platform,
        STRIPE_CONNECT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.connect,
      }),
    ).toEqual([]);
  });

  it("stores Stripe's events from its webhooks, and runs them with its jobs", async () => {
    const clock = new FixedClock('2026-12-09T10:00:00.000Z');
    const handled: string[] = [];
    const container = createContainer(
      testConfig({
        STRIPE_SECRET_KEY: TEST_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.platform,
        STRIPE_CONNECT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.connect,
      }),
      {
        clock,
        logger: new MemoryLogger(),
        payments: new FakePayments(),
        stripeEventHandlers: [
          {
            name: 'ledger',
            types: ['checkout.session.completed'],
            handle: (event) => {
              handled.push(event.id);
              return Promise.resolve();
            },
          },
        ],
      },
    );
    const queue = container.jobs;
    if (!(queue instanceof MemoryJobQueue)) throw new Error('expected the memory job queue');
    try {
      await container.start();
      const body = stripeEventBody(paymentEvent());
      const response = await container.app.request('/api/webhooks/stripe', {
        method: 'POST',
        headers: stripeSigned(body, { at: clock.now(), secret: TEST_WEBHOOK_SECRETS.platform }),
        body,
      });
      expect(response.status).toBe(204);
      expect(handled).toEqual([]);

      expect(await queue.drain()).toMatchObject({ completed: 1, failed: 0 });
      expect(handled).toEqual(['evt_test_1']);
      expect(await container.stripeEvents.replay('evt_test_1')).toMatchObject({
        status: 'processed',
        attempts: 2,
      });
    } finally {
      await container.close();
    }
  });

  it("records a payment into the ledger from Stripe's webhook, with no handler of its own", async () => {
    const clock = new FixedClock('2026-12-09T10:00:00.000Z');
    const stripe = new FakePayments();
    const container = createContainer(
      testConfig({
        STRIPE_SECRET_KEY: TEST_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRETS.platform,
      }),
      { clock, logger: new MemoryLogger(), payments: stripe },
    );
    const queue = container.jobs;
    if (!(queue instanceof MemoryJobQueue)) throw new Error('expected the memory job queue');
    try {
      await container.start();
      const created = await container.app.request('/api/v1/projects', {
        method: 'POST',
        headers: { ...signedInAs('ada'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Spring launch' }),
      });
      const { id: projectId } = (await created.json()) as { id: string };
      const paid = stripe.pay({
        amountCents: 2_500,
        feeCents: 103,
        createdAt: clock.now(),
        metadata: paymentMetadata({
          projectId,
          kind: 'sale',
          sourceKey: 'own_channels',
          originId: null,
          refCode: null,
        }),
      });
      const event = paymentEvent({ id: 'evt_test_pi', type: 'payment_intent.succeeded' });
      const body = stripeEventBody({
        ...event,
        payload: { ...event.payload, data: { object: { id: paid.id, object: 'payment_intent' } } },
      });

      const response = await container.app.request('/api/webhooks/stripe', {
        method: 'POST',
        headers: stripeSigned(body, { at: clock.now(), secret: TEST_WEBHOOK_SECRETS.platform }),
        body,
      });
      expect(response.status).toBe(204);
      expect(await queue.drain()).toMatchObject({ failed: 0 });

      const income = await container.app.request(`/api/v1/projects/${projectId}/income`, {
        headers: signedInAs('ada'),
      });
      expect(await income.json()).toMatchObject({
        items: [{ paymentIntentId: paid.id, status: 'recorded', settlement: { netCents: 2_397 } }],
      });
    } finally {
      await container.close();
    }
  });

  it('sends email with Resend when a key is configured, and to the log otherwise', () => {
    const logger = new MemoryLogger();
    const sender = (env: Record<string, string>) => createEmailSender(testConfig(env), logger);
    // Made up for the test: building the sender calls nobody.
    const key = `re_${randomUUID().replaceAll('-', '')}`;
    expect(sender({})).toBeInstanceOf(ConsoleEmailSender);
    expect(sender({ RESEND_API_KEY: key })).toBeInstanceOf(ResendEmailSender);
    expect(sender({ RESEND_API_KEY: key, EMAIL_MODE: 'log' })).toBeInstanceOf(ConsoleEmailSender);
    // Disabled email queues nothing, so this sender is never called.
    expect(sender({ EMAIL_MODE: 'disabled' })).toBeInstanceOf(ConsoleEmailSender);
  });

  it('runs with email and file storage turned off, saying so once, in the API', async () => {
    const config = testConfig({ EMAIL_MODE: 'disabled', STORAGE_DRIVER: 'none' });
    const warnings = (logger: MemoryLogger) =>
      logger.entries
        .filter(
          (entry) => entry.level === 'warn' && /^(EMAIL_MODE|STORAGE_DRIVER)=/.test(entry.message),
        )
        .map((entry) => entry.message);
    const workerLogger = new MemoryLogger();
    const worker = createContainer(config, { logger: workerLogger, role: 'worker' });
    await worker.close();
    expect(warnings(workerLogger)).toEqual([]);

    const logger = new MemoryLogger();
    const container = createContainer(config, { logger });
    const call = (name: string, method: string, url: string, body?: unknown) =>
      container.app.request(url, {
        method,
        headers: { ...signedInAs(name), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      expect(warnings(logger)).toEqual([
        'EMAIL_MODE=disabled: Troupe sends no email; owners get each invitation link to share',
        'STORAGE_DRIVER=none: uploads answer 503 storage_not_configured; links still work',
      ]);
      const created = await call('ada', 'POST', '/api/v1/projects', { title: 'Spring launch' });
      const { id: projectId } = (await created.json()) as { id: string };
      const project = `/api/v1/projects/${projectId}`;

      const invited = await call('ada', 'POST', `${project}/invitations`, {
        email: 'grace@dev.troupe.localhost',
      });
      expect(invited.status).toBe(201);
      const { link } = (await invited.json()) as { link: string };
      expect(link.startsWith('http://localhost:5173/invitations/claim#token=')).toBe(true);
      const mailbox = await container.app.request('/api/dev/mailbox');
      expect(await mailbox.json()).toEqual({ emails: [] });

      const upload = await call('ada', 'POST', `${project}/assets/uploads`, {
        filename: 'Treatment.pdf',
        size: 32,
      });
      expect(upload.status).toBe(503);
      expect(await upload.json()).toMatchObject({ code: 'storage_not_configured' });
    } finally {
      await container.close();
    }
  });

  it('words briefs with Claude when an Anthropic key is configured, and the template otherwise', () => {
    const logger = new MemoryLogger();
    const unitOfWork = new MemoryUnitOfWork(new MemoryStore(), logger);
    const brief = (env: Record<string, string>) =>
      createBriefWriter(testConfig(env), unitOfWork, logger);
    expect(brief({})).toBeInstanceOf(TemplateBriefWriter);
    // Made up for the test: building the writer calls nobody.
    const key = `sk-ant-${randomUUID().replaceAll('-', '')}`;
    expect(brief({ ANTHROPIC_API_KEY: key })).toBeInstanceOf(ClaudeBriefWriter);
  });

  it('sends email queued in a committed unit through a job, with memory data', async () => {
    const logger = new MemoryLogger();
    const container = createContainer(testConfig(), { logger });
    const sender = new RecordingEmailSender();
    const recorded = createContainer(testConfig(), { logger, emailSender: sender });
    const greeting = {
      name: 'greeting',
      subject: () => 'Hello',
      text: () => 'Hello there.',
      body: () => markup`<p>Hello there.</p>`,
    };
    const queue = (target: typeof container, to: string) =>
      target.unitOfWork.run(() => target.email.queue({ to, template: greeting, data: {} }));
    try {
      await Promise.all([container.start(), recorded.start()]);
      await expect(
        recorded.unitOfWork.run(async () => {
          await recorded.email.queue({ to: 'grace@example.com', template: greeting, data: {} });
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      await queue(recorded, 'ada@example.com');
      await expect
        .poll(() => sender.sent.map((email) => email.to), { timeout: 5_000 })
        .toEqual(['ada@example.com']);

      // Without RESEND_API_KEY the email is written to the log.
      await queue(container, 'ada@example.com');
      await expect
        .poll(() => logger.find('email written to the log (no RESEND_API_KEY)'), {
          timeout: 5_000,
        })
        .toBeDefined();
    } finally {
      await Promise.all([container.close(), recorded.close()]);
    }
  });
});
