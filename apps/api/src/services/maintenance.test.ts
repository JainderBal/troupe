import { describe, expect, it, vi } from 'vitest';
import { MemoryIdempotencyStore } from '../infra/memory-idempotency-store.js';
import { MemoryRateLimitStore } from '../infra/memory-rate-limit-store.js';
import { MemoryEmailRepository } from '../repositories/memory/emails.js';
import {
  MemoryOutboxRepository,
  MemoryProcessedEventRepository,
} from '../repositories/memory/outbox.js';
import { MemoryAgentTokenRepository } from '../repositories/memory/agent-tokens.js';
import { MemoryAgentToolCallRepository } from '../repositories/memory/agent-tool-calls.js';
import { MemoryApplicationRepository } from '../repositories/memory/applications.js';
import { MemoryInvitationRepository } from '../repositories/memory/invitations.js';
import { MemoryPledgeRepository } from '../repositories/memory/pledges.js';
import {
  MemoryDataExportRepository,
  MemoryPrivacyRequestRepository,
} from '../repositories/memory/privacy.js';
import { MemoryNotificationRepository } from '../repositories/memory/notifications.js';
import { MemoryPageVisitRepository } from '../repositories/memory/page-visits.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { MemoryStreamTicketRepository } from '../repositories/memory/realtime.js';
import { MemoryStripeEventRepository } from '../repositories/memory/stripe-events.js';
import { MemoryProcessedWebhookRepository } from '../repositories/memory/webhooks.js';
import { AGENT_CALL_RETENTION_MS, type AgentToolCall } from '../domain/agent-calls.js';
import { type AgentToken, ENDED_TOKEN_RETENTION_MS } from '../domain/agent-tokens.js';
import { DECIDED_APPLICATION_RETENTION_MS } from '../domain/applications.js';
import { UNCHARGED_PLEDGE_EMAIL_RETENTION_MS } from '../domain/campaigns.js';
import { DATA_EXPORT_STALE_MS } from '../domain/data-exports.js';
import { CLOSED_INVITATION_RETENTION_MS } from '../domain/invitations.js';
import { DONE_PRIVACY_REQUEST_RETENTION_MS } from '../domain/privacy-requests.js';
import { NOTIFICATION_RETENTION_MS, type Notification } from '../domain/notifications.js';
import { VISIT_WINDOW_MS } from '../domain/public-pages.js';
import { STRIPE_EVENT_RETENTION_MS } from '../domain/stripe-events.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { EMAIL_RETENTION_MS } from './email/email-service.js';
import { EVENT_RETENTION_MS, MaintenanceService } from './maintenance.js';
import { WEBHOOK_RETENTION_MS } from './user-sync.js';

describe('MaintenanceService.purgeExpired', () => {
  it('deletes expired keys and ended windows, keeps the rest, and logs the counts', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const idempotencyStore = new MemoryIdempotencyStore();
    const rateLimitStore = new MemoryRateLimitStore();
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const outbox = new MemoryOutboxRepository(store, uow);
    const processed = new MemoryProcessedEventRepository(store, uow);
    const logger = new MemoryLogger();
    const service = new MaintenanceService({
      clock,
      idempotencyStore,
      rateLimitStore,
      outbox,
      processed,
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger,
    });

    const claim = (key: string, expiresAt: string) =>
      idempotencyStore.claim({
        scope: 'user:u1',
        key,
        claimId: `claim-${key}`,
        fingerprint: 'f',
        now: clock.now(),
        lockedUntil: new Date('2026-02-01T10:01:00.000Z'),
        expiresAt: new Date(expiresAt),
      });
    await claim('old', '2026-02-01T10:30:00.000Z');
    await claim('fresh', '2026-02-02T10:00:00.000Z');
    await rateLimitStore.hit('ip:203.0.113.1', 60_000, clock.now());
    await rateLimitStore.hit('ip:203.0.113.2', 60_000, new Date('2026-02-01T11:00:00.000Z'));

    clock.set('2026-02-01T11:00:30.000Z');
    const counts = {
      idempotencyKeys: 1,
      rateLimitWindows: 1,
      outboxEvents: 0,
      processedEvents: 0,
      emails: 0,
      processedWebhooks: 0,
      streamTickets: 0,
      notifications: 0,
      agentTokens: 0,
      agentToolCalls: 0,
      pageVisitors: 0,
      pageVisitSalts: 0,
      stripeEvents: 0,
      applications: 0,
      invitations: 0,
      pledgeEmails: 0,
      dataExports: 0,
      privacyRequests: 0,
    };
    expect(await service.purgeExpired()).toEqual(counts);
    expect(rateLimitStore.size).toBe(1);
    expect(logger.find('expired rows purged')?.fields).toEqual(counts);
    expect(await service.purgeExpired()).toEqual({
      ...counts,
      idempotencyKeys: 0,
      rateLimitWindows: 0,
    });
  });

  it('deletes events relayed, and processed, longer ago than the retention period', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const outbox = new MemoryOutboxRepository(store, uow);
    const processed = new MemoryProcessedEventRepository(store, uow);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox,
      processed,
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const ids = new SequentialIds();
    const event = {
      id: ids.next(),
      type: 'task.created',
      projectId: ids.next(),
      actorId: 'user-1',
      via: 'web' as const,
      audience: { kind: 'members' } as const,
      payload: {},
      occurredAt: clock.now(),
    };
    await uow.run(async () => {
      await outbox.append([event]);
      await outbox.sequencePending(10, clock.now());
      await outbox.markRelayed([event.id], clock.now());
      await processed.markProcessed('activity', event.id, clock.now());
    });

    clock.advance({ ms: EVENT_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ outboxEvents: 0, processedEvents: 0 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ outboxEvents: 1, processedEvents: 1 });
    expect(await outbox.get(event.id)).toBeNull();
  });

  it('forgets webhook deliveries processed longer ago than the retention period', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const processedWebhooks = new MemoryProcessedWebhookRepository(store, uow);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks,
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    await uow.run(() => processedWebhooks.markProcessed('clerk', 'msg_1', clock.now()));

    clock.advance({ ms: WEBHOOK_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ processedWebhooks: 0 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ processedWebhooks: 1 });
  });

  it('deletes emails queued longer ago than the retention period', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const emails = new MemoryEmailRepository(store, uow);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails,
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const id = new SequentialIds().next();
    await uow.run(() =>
      emails.insert({
        id,
        template: 'invitation',
        source: 'app',
        recipientHash: 'recipient-1',
        to: 'ada@example.com',
        subject: 'You are invited',
        text: 'Join the project.',
        html: '<p>Join the project.</p>',
        createdAt: clock.now(),
      }),
    );

    clock.advance({ ms: EMAIL_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ emails: 0 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ emails: 1 });
    expect(await emails.get(id)).toBeNull();
  });

  it('deletes stream tickets that expired unredeemed', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const streamTickets = new MemoryStreamTicketRepository(store);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets,
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const ticket = (hash: string, expiresAt: string) =>
      streamTickets.insert({
        hash,
        userId: 'user-1',
        createdAt: clock.now(),
        expiresAt: new Date(expiresAt),
      });
    await ticket('expired', '2026-02-01T10:00:30.000Z');
    await ticket('open', '2026-02-01T10:01:30.000Z');

    clock.set('2026-02-01T10:01:00.000Z');
    expect(await service.purgeExpired()).toMatchObject({ streamTickets: 1 });
    expect(await streamTickets.redeem('open', clock.now())).toBe('user-1');
  });

  it('deletes notifications about what happened longer ago than the retention period', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const notifications = new MemoryNotificationRepository(store);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications,
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const ids = new SequentialIds();
    const notify = (createdAt: Date, readAt: Date | null) => {
      const notification: Notification = {
        id: ids.next(),
        userId: 'user-1',
        eventId: ids.next(),
        type: 'terms_waiting',
        data: { proposalId: ids.next(), version: 1 },
        projectId: null,
        actorId: 'user-2',
        via: 'web',
        createdAt,
        readAt,
      };
      return notifications.insert(notification);
    };
    await notify(clock.now(), clock.now());
    await notify(new Date(clock.now().getTime() + 60_000), null);

    clock.advance({ ms: NOTIFICATION_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ notifications: 0 });
    clock.advance({ ms: 1 });
    // Read or not, once past the retention period.
    expect(await service.purgeExpired()).toMatchObject({ notifications: 1 });
    clock.advance({ minutes: 1 });
    expect(await service.purgeExpired()).toMatchObject({ notifications: 1 });
    expect(await notifications.countUnread('user-1')).toBe(0);
  });

  it('deletes agent tokens revoked or expired longer ago than the retention period', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const agentTokens = new MemoryAgentTokenRepository(store);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens,
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const ids = new SequentialIds();
    const made = clock.now();
    const later = (minutes: number) => new Date(made.getTime() + minutes * 60_000);
    const token = (prefix: string, ended: Partial<AgentToken>): AgentToken => ({
      id: ids.next(),
      userId: 'user-1',
      name: 'Laptop',
      projectId: null,
      prefix,
      secretHash: '0'.repeat(64),
      createdAt: made,
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
      ...ended,
    });
    await agentTokens.insert(token('revoked1', { revokedAt: made }));
    await agentTokens.insert(token('expired1', { expiresAt: later(1) }));
    await agentTokens.insert(token('lasting1', {}));

    clock.advance({ ms: ENDED_TOKEN_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ agentTokens: 0 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ agentTokens: 1 });
    clock.advance({ minutes: 1 });
    expect(await service.purgeExpired()).toMatchObject({ agentTokens: 1 });
    expect((await agentTokens.listForUser('user-1')).map(({ prefix }) => prefix)).toEqual([
      'lasting1',
    ]);
  });

  it("deletes agents' tool calls made longer ago than the retention period", async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const agentToolCalls = new MemoryAgentToolCallRepository(store);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls,
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const ids = new SequentialIds();
    const call = (minutes: number): AgentToolCall => ({
      id: ids.next(),
      tokenId: 'token-1',
      userId: 'user-1',
      tool: 'whoami',
      projectId: null,
      outcome: 'ok',
      errorCode: null,
      durationMs: 3,
      createdAt: new Date(clock.now().getTime() + minutes * 60_000),
    });
    await agentToolCalls.insert(call(0));
    await agentToolCalls.insert(call(1));

    clock.advance({ ms: AGENT_CALL_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ agentToolCalls: 0 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ agentToolCalls: 1 });
    expect(await agentToolCalls.listForToken('token-1', 10)).toHaveLength(1);
  });

  it('forgets page visitors after their hour, and visitor salts after their day (#92)', async () => {
    const clock = new FixedClock('2026-02-01T23:30:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const pageVisits = new MemoryPageVisitRepository(store, uow);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits,
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const visit = (visitorKey: string) =>
      uow.run(() =>
        pageVisits.count(
          { projectId: 'p1', memberId: null, visitorKey, day: '2026-02-01', at: clock.now() },
          new Date(clock.now().getTime() - VISIT_WINDOW_MS),
        ),
      );
    await visit('first');
    await pageVisits.salt('2026-02-01', 'a'.repeat(43));
    clock.advance({ ms: 10 * 60_000 });
    await visit('second');

    clock.advance({ ms: VISIT_WINDOW_MS - 10 * 60_000 });
    expect(await service.purgeExpired()).toMatchObject({ pageVisitors: 0, pageVisitSalts: 1 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ pageVisitors: 1, pageVisitSalts: 0 });
    // The visitor still within their hour is still counted once.
    expect(await visit('second')).toBe(false);
    expect(await visit('first')).toBe(true);
  });

  it('deletes Stripe events handled longer ago than the retention period (#36)', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const stripeEvents = new MemoryStripeEventRepository(store, uow);
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents,
      applications: new MemoryApplicationRepository(store),
      invitations: new MemoryInvitationRepository(store, uow),
      pledges: new MemoryPledgeRepository(store, uow),
      dataExports: new MemoryDataExportRepository(store, uow),
      privacyRequests: new MemoryPrivacyRequestRepository(store, uow),
      logger: new MemoryLogger(),
    });
    const storeEvent = (id: string) =>
      uow.run(() =>
        stripeEvents.insert({
          id,
          endpoint: 'platform',
          type: 'checkout.session.completed',
          account: null,
          payload: {},
          createdAt: clock.now(),
          receivedAt: clock.now(),
        }),
      );
    for (const id of ['evt_handled', 'evt_failed', 'evt_pending']) await storeEvent(id);
    await stripeEvents.recordAttempt('evt_handled', { status: 'processed', at: clock.now() });
    await stripeEvents.recordAttempt('evt_failed', {
      status: 'failed',
      error: 'The ledger was locked.',
      final: true,
    });

    clock.advance({ ms: STRIPE_EVENT_RETENTION_MS });
    expect(await service.purgeExpired()).toMatchObject({ stripeEvents: 0 });
    clock.advance({ ms: 1 });
    expect(await service.purgeExpired()).toMatchObject({ stripeEvents: 1 });

    expect(await stripeEvents.get('evt_handled')).toBeNull();
    // Failed and pending events wait for someone to handle them.
    expect(await stripeEvents.get('evt_failed')).not.toBeNull();
    expect(await stripeEvents.get('evt_pending')).not.toBeNull();
  });

  it('forgets what privacy asks once each window has passed (#58)', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const store = new MemoryStore();
    const uow = new MemoryUnitOfWork(store, new MemoryLogger());
    const applications = new MemoryApplicationRepository(store);
    const invitations = new MemoryInvitationRepository(store, uow);
    const pledges = new MemoryPledgeRepository(store, uow);
    const decided = vi.spyOn(applications, 'purgeDecidedBefore');
    const closed = vi.spyOn(invitations, 'purgeClosedBefore');
    const uncharged = vi.spyOn(pledges, 'forgetUnchargedEmails');
    const dataExports = new MemoryDataExportRepository(store, uow);
    const privacyRequests = new MemoryPrivacyRequestRepository(store, uow);
    const exportsPurged = vi.spyOn(dataExports, 'purge');
    const requestsPurged = vi.spyOn(privacyRequests, 'purge');
    const service = new MaintenanceService({
      clock,
      idempotencyStore: new MemoryIdempotencyStore(),
      rateLimitStore: new MemoryRateLimitStore(),
      outbox: new MemoryOutboxRepository(store, uow),
      processed: new MemoryProcessedEventRepository(store, uow),
      emails: new MemoryEmailRepository(store, uow),
      processedWebhooks: new MemoryProcessedWebhookRepository(store, uow),
      streamTickets: new MemoryStreamTicketRepository(store),
      notifications: new MemoryNotificationRepository(store),
      agentTokens: new MemoryAgentTokenRepository(store),
      agentToolCalls: new MemoryAgentToolCallRepository(store),
      pageVisits: new MemoryPageVisitRepository(store, uow),
      stripeEvents: new MemoryStripeEventRepository(store, uow),
      applications,
      invitations,
      pledges,
      dataExports,
      privacyRequests,
      logger: new MemoryLogger(),
    });

    await service.purgeExpired();

    const ago = (ms: number) => new Date(clock.now().getTime() - ms);
    expect(decided).toHaveBeenCalledWith(ago(DECIDED_APPLICATION_RETENTION_MS));
    expect(closed).toHaveBeenCalledWith(ago(CLOSED_INVITATION_RETENTION_MS));
    expect(uncharged).toHaveBeenCalledWith(ago(UNCHARGED_PLEDGE_EMAIL_RETENTION_MS));
    expect(exportsPurged).toHaveBeenCalledWith(clock.now(), ago(DATA_EXPORT_STALE_MS));
    expect(requestsPurged).toHaveBeenCalledWith(
      clock.now(),
      ago(DONE_PRIVACY_REQUEST_RETENTION_MS),
    );
    expect([DECIDED_APPLICATION_RETENTION_MS, CLOSED_INVITATION_RETENTION_MS]).toEqual([
      90 * 24 * 60 * 60_000,
      90 * 24 * 60 * 60_000,
    ]);
    expect(UNCHARGED_PLEDGE_EMAIL_RETENTION_MS).toBe(30 * 24 * 60 * 60_000);
  });
});
