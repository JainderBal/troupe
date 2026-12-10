import { AGENT_CALL_RETENTION_MS } from '../domain/agent-calls.js';
import { DECIDED_APPLICATION_RETENTION_MS } from '../domain/applications.js';
import { UNCHARGED_PLEDGE_EMAIL_RETENTION_MS } from '../domain/campaigns.js';
import { DATA_EXPORT_STALE_MS } from '../domain/data-exports.js';
import { CLOSED_INVITATION_RETENTION_MS } from '../domain/invitations.js';
import { DONE_PRIVACY_REQUEST_RETENTION_MS } from '../domain/privacy-requests.js';
import { ENDED_TOKEN_RETENTION_MS } from '../domain/agent-tokens.js';
import { NOTIFICATION_RETENTION_MS } from '../domain/notifications.js';
import { VISIT_WINDOW_MS } from '../domain/public-pages.js';
import { STRIPE_EVENT_RETENTION_MS } from '../domain/stripe-events.js';
import type { Clock } from '../ports/clock.js';
import type { IdempotencyStore } from '../ports/idempotency.js';
import type { Logger } from '../ports/logger.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { DataExportRepository } from '../repositories/data-exports.js';
import type { InvitationRepository } from '../repositories/invitations.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { PrivacyRequestRepository } from '../repositories/privacy-requests.js';
import type { AgentTokenRepository } from '../repositories/agent-tokens.js';
import type { AgentToolCallRepository } from '../repositories/agent-tool-calls.js';
import type { EmailRepository } from '../repositories/emails.js';
import type { NotificationRepository } from '../repositories/notifications.js';
import type { OutboxRepository, ProcessedEventRepository } from '../repositories/outbox.js';
import type { PageVisitRepository } from '../repositories/page-visits.js';
import type { StreamTicketRepository } from '../repositories/realtime.js';
import type { StripeEventRepository } from '../repositories/stripe-events.js';
import type { ProcessedWebhookRepository } from '../repositories/webhooks.js';
import { EMAIL_RETENTION_MS } from './email/email-service.js';
import { WEBHOOK_RETENTION_MS } from './user-sync.js';

/** Relayed events are kept this long, so a reader can catch up on a stream after a while away. */
export const EVENT_RETENTION_MS = 30 * 24 * 60 * 60_000;

export interface MaintenanceDeps {
  readonly clock: Clock;
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
  readonly outbox: OutboxRepository;
  readonly processed: ProcessedEventRepository;
  readonly emails: EmailRepository;
  readonly processedWebhooks: ProcessedWebhookRepository;
  readonly streamTickets: StreamTicketRepository;
  readonly notifications: NotificationRepository;
  readonly agentTokens: AgentTokenRepository;
  readonly agentToolCalls: AgentToolCallRepository;
  readonly pageVisits: PageVisitRepository;
  readonly stripeEvents: StripeEventRepository;
  readonly applications: ApplicationRepository;
  readonly invitations: InvitationRepository;
  readonly pledges: PledgeRepository;
  readonly dataExports: DataExportRepository;
  readonly privacyRequests: PrivacyRequestRepository;
  readonly logger: Logger;
}

export interface PurgeResult {
  readonly idempotencyKeys: number;
  readonly rateLimitWindows: number;
  readonly outboxEvents: number;
  readonly processedEvents: number;
  readonly emails: number;
  readonly processedWebhooks: number;
  readonly streamTickets: number;
  readonly notifications: number;
  readonly agentTokens: number;
  readonly agentToolCalls: number;
  readonly pageVisitors: number;
  readonly pageVisitSalts: number;
  readonly stripeEvents: number;
  readonly applications: number;
  readonly invitations: number;
  readonly pledgeEmails: number;
  readonly dataExports: number;
  readonly privacyRequests: number;
}

/** Housekeeping the worker runs on a schedule, so tables only hold rows that still matter. */
export class MaintenanceService {
  readonly #deps: MaintenanceDeps;

  constructor(deps: MaintenanceDeps) {
    this.#deps = deps;
  }

  /**
   * Deletes expired idempotency keys, ended rate-limit windows, events (with the records of who
   * processed them) relayed more than `EVENT_RETENTION_MS` ago, emails queued more than
   * `EMAIL_RETENTION_MS` ago, webhook deliveries processed more than `WEBHOOK_RETENTION_MS`
   * ago, stream tickets that expired unredeemed, notifications about what happened more than
   * `NOTIFICATION_RETENTION_MS` ago, agent tokens revoked or expired more than
   * `ENDED_TOKEN_RETENTION_MS` ago, agents' tool calls made more than `AGENT_CALL_RETENTION_MS`
   * ago, page visitors (#92) counted more than `VISIT_WINDOW_MS` ago, whom nothing needs any more,
   * the visitor salts of days (UTC) before today, and Stripe events (#36) processed or ignored more
   * than `STRIPE_EVENT_RETENTION_MS` ago. Failed and pending events stay until they are handled.
   * Then what people's privacy asks (#58): applications decided more than
   * `DECIDED_APPLICATION_RETENTION_MS` ago, with their files and the owners' notes, invitations
   * closed more than `CLOSED_INVITATION_RETENTION_MS` ago, and the email of each pledge never
   * charged whose campaign ended more than `UNCHARGED_PLEDGE_EMAIL_RETENTION_MS` ago; data exports
   * expired, or still pending `DATA_EXPORT_STALE_MS` after they were asked for (failed); privacy
   * requests expired unconfirmed, with their addresses, and done ones made more than
   * `DONE_PRIVACY_REQUEST_RETENTION_MS` ago.
   */
  async purgeExpired(): Promise<PurgeResult> {
    const now = this.#deps.clock.now();
    const before = (ms: number) => new Date(now.getTime() - ms);
    const eventCutoff = before(EVENT_RETENTION_MS);
    const [
      idempotencyKeys,
      rateLimitWindows,
      outboxEvents,
      processedEvents,
      emails,
      webhooks,
      streamTickets,
      notifications,
      agentTokens,
      agentToolCalls,
      pageVisitors,
      pageVisitSalts,
      stripeEvents,
      applications,
      invitations,
      pledgeEmails,
      dataExports,
      privacyRequests,
    ] = await Promise.all([
      this.#deps.idempotencyStore.purgeExpired(now),
      this.#deps.rateLimitStore.purgeExpired(now),
      this.#deps.outbox.purgeRelayed(eventCutoff),
      this.#deps.processed.purgeBefore(eventCutoff),
      this.#deps.emails.purgeBefore(before(EMAIL_RETENTION_MS)),
      this.#deps.processedWebhooks.purgeBefore(before(WEBHOOK_RETENTION_MS)),
      this.#deps.streamTickets.purgeExpired(now),
      this.#deps.notifications.purgeBefore(before(NOTIFICATION_RETENTION_MS)),
      this.#deps.agentTokens.purgeEndedBefore(before(ENDED_TOKEN_RETENTION_MS)),
      this.#deps.agentToolCalls.purgeBefore(before(AGENT_CALL_RETENTION_MS)),
      this.#deps.pageVisits.purgeVisitors(before(VISIT_WINDOW_MS)),
      this.#deps.pageVisits.purgeSalts(now.toISOString().slice(0, 10)),
      this.#deps.stripeEvents.purgeFinishedBefore(before(STRIPE_EVENT_RETENTION_MS)),
      this.#deps.applications.purgeDecidedBefore(before(DECIDED_APPLICATION_RETENTION_MS)),
      this.#deps.invitations.purgeClosedBefore(before(CLOSED_INVITATION_RETENTION_MS)),
      this.#deps.pledges.forgetUnchargedEmails(before(UNCHARGED_PLEDGE_EMAIL_RETENTION_MS)),
      this.#deps.dataExports.purge(now, before(DATA_EXPORT_STALE_MS)),
      this.#deps.privacyRequests.purge(now, before(DONE_PRIVACY_REQUEST_RETENTION_MS)),
    ]);
    const result = {
      idempotencyKeys,
      rateLimitWindows,
      outboxEvents,
      processedEvents,
      emails,
      processedWebhooks: webhooks,
      streamTickets,
      notifications,
      agentTokens,
      agentToolCalls,
      pageVisitors,
      pageVisitSalts,
      stripeEvents,
      applications,
      invitations,
      pledgeEmails,
      dataExports,
      privacyRequests,
    };
    this.#deps.logger.info(result, 'expired rows purged');
    return result;
  }
}
