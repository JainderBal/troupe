import { randomBytes } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { appInfo } from './app-info.js';
import { type Config, ConfigError, loadConfig } from './config/env.js';
import { createApp } from './http/app.js';
import { createMcpEndpoint } from './mcp/server.js';
import { ClerkIdentityProvider } from './infra/clerk-identity.js';
import { ClerkWebhookReceiver } from './infra/clerk-webhooks.js';
import type { AppEnv, HttpSettings } from './http/types.js';
import { ConsoleEmailSender } from './infra/console-email.js';
import { createPostgresDatabase, type PostgresDatabase } from './infra/db/database.js';
import {
  PostgresEmailRepository,
  PostgresEmailSuppressionRepository,
} from './infra/db/email-repository.js';
import { PostgresIdempotencyStore } from './infra/db/idempotency-store.js';
import { PgBossJobQueue } from './infra/db/job-queue.js';
import { PostgresListener } from './infra/db/listener.js';
import {
  OUTBOX_CHANNEL,
  PostgresOutboxRepository,
  PostgresProcessedEventRepository,
} from './infra/db/outbox-repository.js';
import { PostgresRateLimitStore } from './infra/db/rate-limit-store.js';
import { PostgresRealtimeHub } from './infra/db/realtime-hub.js';
import { PostgresUnitOfWork } from './infra/db/unit-of-work.js';
import { MemoryIdempotencyStore } from './infra/memory-idempotency-store.js';
import { MemoryJobQueue } from './infra/memory-job-queue.js';
import { MemoryRateLimitStore } from './infra/memory-rate-limit-store.js';
import { MemoryRealtimeHub } from './infra/memory-realtime-hub.js';
import { SentryReporter } from './infra/sentry.js';
import { createOtlpTelemetry, type OtelTelemetry, parseOtlpHeaders } from './infra/telemetry.js';
import { traced } from './infra/traced.js';
import { NO_ERROR_REPORTER, type ErrorReporter } from './ports/error-reporter.js';
import { NO_TELEMETRY, type Telemetry } from './ports/telemetry.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from './infra/db/project-repository.js';
import { PostgresInvitationRepository } from './infra/db/invitation-repository.js';
import { PostgresTermsRepository } from './infra/db/terms-repository.js';
import { PostgresActivityRepository } from './infra/db/activity-repository.js';
import { PostgresOpsRepository } from './infra/db/ops-repository.js';
import { PostgresChatRepository } from './infra/db/chat-repository.js';
import { PostgresReadRepository } from './infra/db/read-repository.js';
import { PostgresStreamTicketRepository } from './infra/db/stream-ticket-repository.js';
import { PostgresStripeEventRepository } from './infra/db/stripe-event-repository.js';
import {
  PostgresIncomeRepository,
  PostgresLedgerRepository,
  PostgresReconciliationRepository,
} from './infra/db/ledger-repository.js';
import { PostgresPayoutAccountRepository } from './infra/db/payout-account-repository.js';
import {
  PostgresPayoutRepository,
  PostgresPayoutUnwindRepository,
  PostgresTransferRepository,
} from './infra/db/payout-repository.js';
import { PostgresCampaignRepository } from './infra/db/campaign-repository.js';
import { PostgresOfferRepository } from './infra/db/offer-repository.js';
import { PostgresPurchaseRepository } from './infra/db/purchase-repository.js';
import { PostgresSettleUpRepository } from './infra/db/settle-up-repository.js';
import { PostgresCreditRepository } from './infra/db/credit-repository.js';
import { PostgresSecurityEventRepository } from './infra/db/security-event-repository.js';
import {
  PostgresCancelRequestRepository,
  PostgresShipByWarningRepository,
} from './infra/db/cancel-request-repository.js';
import { PostgresPledgeRepository } from './infra/db/pledge-repository.js';
import { PostgresContributionRepository } from './infra/db/contribution-repository.js';
import { PostgresCostChangeRepository } from './infra/db/cost-change-repository.js';
import { PostgresCostRepository } from './infra/db/cost-repository.js';
import { PostgresNoteRepository } from './infra/db/note-repository.js';
import { PostgresBriefRepository } from './infra/db/brief-repository.js';
import { PostgresRoleRepository } from './infra/db/role-repository.js';
import { PostgresApplicantNoteRepository } from './infra/db/applicant-note-repository.js';
import { PostgresKitRepository } from './infra/db/kit-repository.js';
import { PostgresSubmissionRepository } from './infra/db/submission-repository.js';
import { PostgresAgentReviewRepository } from './infra/db/agent-review-repository.js';
import { PostgresApplicationRepository } from './infra/db/application-repository.js';
import { PostgresPageVisitRepository } from './infra/db/page-visit-repository.js';
import { anthropicBriefClient, ClaudeBriefWriter } from './infra/claude-brief-writer.js';
import { TemplateBriefWriter } from './infra/template-brief-writer.js';
import { PostgresTaskProposalRepository } from './infra/db/task-proposal-repository.js';
import { PostgresTaskRepository } from './infra/db/task-repository.js';
import { PostgresAgreementRepository } from './infra/db/agreement-repository.js';
import { PostgresAssetRepository } from './infra/db/asset-repository.js';
import { PostgresNotificationRepository } from './infra/db/notification-repository.js';
import { PostgresAgentTokenRepository } from './infra/db/agent-token-repository.js';
import { PostgresAgentToolCallRepository } from './infra/db/agent-tool-call-repository.js';
import { PostgresAgentSessionRepository } from './infra/db/agent-session-repository.js';
import {
  PostgresDataExportRepository,
  PostgresPrivacyRequestRepository,
} from './infra/db/privacy-repository.js';
import { PostgresUserRepository } from './infra/db/user-repository.js';
import { RandomRefCodes } from './infra/random-ref-codes.js';
import { PostgresProcessedWebhookRepository } from './infra/db/webhook-repository.js';
import { DevIdentityProvider } from './infra/dev-identity.js';
import { LocalObjectStorage } from './infra/local-storage.js';
import { NoObjectStorage } from './infra/no-storage.js';
import { createPinoLogger } from './infra/pino-logger.js';
import { PollingLoop } from './infra/polling-loop.js';
import { ResendEmailSender } from './infra/resend-email.js';
import { S3ObjectStorage } from './infra/s3-storage.js';
import { StripePayments, StripeWebhookReceiver } from './infra/stripe.js';
import { systemClock } from './infra/system-clock.js';
import { UuidV7Generator } from './infra/uuid-v7.js';
import { registerJobs } from './jobs/definition.js';
import { type EventConsumer, subscriptionOf } from './jobs/consumers.js';
import { EVENT_CONSUMERS, jobsWith, queueSpecs } from './jobs/index.js';
import type { Clock } from './ports/clock.js';
import type { BriefWriter } from './ports/brief-writer.js';
import type { EmailSender } from './ports/email.js';
import type { HealthCheck } from './ports/health.js';
import type { IdempotencyStore } from './ports/idempotency.js';
import type { IdentityProvider, IdentityWebhooks } from './ports/identity.js';
import type { IdGenerator } from './ports/ids.js';
import type { JobFailures, JobQueue, QueueSpec } from './ports/jobs.js';
import type { Logger } from './ports/logger.js';
import type { PaymentWebhooks, Payments } from './ports/payments.js';
import type { RateLimitStore } from './ports/rate-limit.js';
import type { RealtimeHub } from './ports/realtime.js';
import type { LocalObjectEndpoints, ObjectStorage } from './ports/storage.js';
import type { EmailRepository, EmailSuppressionRepository } from './repositories/emails.js';
import {
  MemoryEmailRepository,
  MemoryEmailSuppressionRepository,
} from './repositories/memory/emails.js';
import {
  MemoryOutboxRepository,
  MemoryProcessedEventRepository,
} from './repositories/memory/outbox.js';
import { MemoryStore } from './repositories/memory/store.js';
import { MemoryUnitOfWork } from './repositories/memory/unit-of-work.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from './repositories/memory/projects.js';
import { MemoryInvitationRepository } from './repositories/memory/invitations.js';
import { MemoryTermsRepository } from './repositories/memory/terms.js';
import { MemoryActivityRepository } from './repositories/memory/activity.js';
import { MemoryOpsRepository } from './repositories/memory/ops.js';
import { MemoryChatRepository } from './repositories/memory/chat.js';
import { MemoryReadRepository } from './repositories/memory/reads.js';
import { MemoryStreamTicketRepository } from './repositories/memory/realtime.js';
import { MemoryStripeEventRepository } from './repositories/memory/stripe-events.js';
import {
  MemoryIncomeRepository,
  MemoryLedgerRepository,
  MemoryReconciliationRepository,
} from './repositories/memory/ledger.js';
import { MemoryPayoutAccountRepository } from './repositories/memory/payout-accounts.js';
import {
  MemoryPayoutRepository,
  MemoryPayoutUnwindRepository,
  MemoryTransferRepository,
} from './repositories/memory/payouts.js';
import { MemoryCampaignRepository } from './repositories/memory/campaigns.js';
import { MemoryOfferRepository } from './repositories/memory/offers.js';
import { MemoryPurchaseRepository } from './repositories/memory/purchases.js';
import { MemorySettleUpRepository } from './repositories/memory/settle-ups.js';
import { MemoryCreditRepository } from './repositories/memory/credits.js';
import { MemorySecurityEventRepository } from './repositories/memory/security-events.js';
import {
  MemoryCancelRequestRepository,
  MemoryShipByWarningRepository,
} from './repositories/memory/cancel-requests.js';
import { MemoryPledgeRepository } from './repositories/memory/pledges.js';
import { MemoryContributionRepository } from './repositories/memory/contributions.js';
import { MemoryCostChangeRepository } from './repositories/memory/cost-changes.js';
import { MemoryCostRepository } from './repositories/memory/costs.js';
import { MemoryNoteRepository } from './repositories/memory/notes.js';
import { MemoryBriefRepository } from './repositories/memory/briefs.js';
import { MemoryRoleRepository } from './repositories/memory/roles.js';
import { MemoryApplicantNoteRepository } from './repositories/memory/applicant-notes.js';
import { MemoryKitRepository } from './repositories/memory/kits.js';
import { MemorySubmissionRepository } from './repositories/memory/submissions.js';
import { MemoryAgentReviewRepository } from './repositories/memory/agent-reviews.js';
import { MemoryApplicationRepository } from './repositories/memory/applications.js';
import { MemoryPageVisitRepository } from './repositories/memory/page-visits.js';
import { MemoryTaskProposalRepository } from './repositories/memory/task-proposals.js';
import { MemoryTaskRepository } from './repositories/memory/tasks.js';
import { MemoryAgreementRepository } from './repositories/memory/agreements.js';
import { MemoryAssetRepository } from './repositories/memory/assets.js';
import { MemoryNotificationRepository } from './repositories/memory/notifications.js';
import { MemoryAgentTokenRepository } from './repositories/memory/agent-tokens.js';
import { MemoryAgentToolCallRepository } from './repositories/memory/agent-tool-calls.js';
import { MemoryAgentSessionRepository } from './repositories/memory/agent-sessions.js';
import type { ActivityRepository } from './repositories/activity.js';
import type { OpsRepository } from './repositories/ops.js';
import type { ChatRepository } from './repositories/chat.js';
import type { ReadRepository } from './repositories/reads.js';
import type { StreamTicketRepository } from './repositories/realtime.js';
import type { StripeEventRepository } from './repositories/stripe-events.js';
import type {
  IncomeRepository,
  LedgerRepository,
  ReconciliationRepository,
} from './repositories/ledger.js';
import type { PayoutAccountRepository } from './repositories/payout-accounts.js';
import type {
  PayoutRepository,
  PayoutUnwindRepository,
  TransferRepository,
} from './repositories/payouts.js';
import type { CampaignRepository } from './repositories/campaigns.js';
import type { OfferRepository } from './repositories/offers.js';
import type { PurchaseRepository } from './repositories/purchases.js';
import type { SettleUpRepository } from './repositories/settle-ups.js';
import type { CreditRepository } from './repositories/credits.js';
import type { SecurityEventRepository } from './repositories/security-events.js';
import type {
  CancelRequestRepository,
  ShipByWarningRepository,
} from './repositories/cancel-requests.js';
import type { PledgeRepository } from './repositories/pledges.js';
import type { ContributionRepository } from './repositories/contributions.js';
import type { CostChangeRepository } from './repositories/cost-changes.js';
import type { CostRepository } from './repositories/costs.js';
import type { NoteRepository } from './repositories/notes.js';
import type { TaskProposalRepository } from './repositories/task-proposals.js';
import type { TaskRepository } from './repositories/tasks.js';
import type { AgreementRepository } from './repositories/agreements.js';
import type { AssetRepository } from './repositories/assets.js';
import type { NotificationRepository } from './repositories/notifications.js';
import type { AgentTokenRepository } from './repositories/agent-tokens.js';
import type { AgentToolCallRepository } from './repositories/agent-tool-calls.js';
import type { AgentSessionRepository } from './repositories/agent-sessions.js';
import type { BriefRepository } from './repositories/briefs.js';
import type { RoleRepository } from './repositories/roles.js';
import type { ApplicantNoteRepository } from './repositories/applicant-notes.js';
import type { KitRepository } from './repositories/kits.js';
import type { SubmissionRepository } from './repositories/submissions.js';
import type { AgentReviewRepository } from './repositories/agent-reviews.js';
import type { ApplicationRepository } from './repositories/applications.js';
import type { DataExportRepository } from './repositories/data-exports.js';
import type { PrivacyRequestRepository } from './repositories/privacy-requests.js';
import type { PageVisitRepository } from './repositories/page-visits.js';
import {
  MemoryDataExportRepository,
  MemoryPrivacyRequestRepository,
} from './repositories/memory/privacy.js';
import { MemoryUserRepository } from './repositories/memory/users.js';
import { MemoryProcessedWebhookRepository } from './repositories/memory/webhooks.js';
import type { OutboxRepository, ProcessedEventRepository } from './repositories/outbox.js';
import type { UnitOfWork } from './repositories/unit-of-work.js';
import type { InvitationRepository } from './repositories/invitations.js';
import type { TermsRepository } from './repositories/terms.js';
import type { MembershipRepository, ProjectRepository } from './repositories/projects.js';
import type { UserRepository } from './repositories/users.js';
import type { ProcessedWebhookRepository } from './repositories/webhooks.js';
import { EmailService } from './services/email/email-service.js';
import { Authz } from './services/authz.js';
import { EventConsumption, EventRecorder } from './services/events.js';
import { IdentityService } from './services/identity.js';
import { InvitationService } from './services/invitations.js';
import { ProposalCanceller, TermsService } from './services/terms.js';
import { ActivityService } from './services/activity.js';
import { AgreementRecorder, AgreementService } from './services/agreements.js';
import { ApplicantNoteService } from './services/applicant-notes.js';
import { KitService } from './services/kits.js';
import { AccountService } from './services/account.js';
import { ApplicationService } from './services/applications.js';
import { DataExportService } from './services/data-exports.js';
import { PersonalData } from './services/personal-data.js';
import { PrivacyRequestService } from './services/privacy-requests.js';
import { AssetService } from './services/assets.js';
import { NotificationService } from './services/notifications.js';
import { AgentTokenSecrets } from './services/agent-token-secrets.js';
import { ProjectPageService } from './services/project-pages.js';
import { PublicPageService } from './services/public-pages.js';
import { RoleService } from './services/roles.js';
import { AgentWorkService } from './services/agent-work.js';
import { AgentCallService } from './services/agent-calls.js';
import { AgentActivityService } from './services/agent-activity.js';
import { ClaudeCodeService } from './services/claude-code.js';
import { AgentTokenService } from './services/agent-tokens.js';
import { LifecycleService } from './services/lifecycle.js';
import { MaintenanceService } from './services/maintenance.js';
import { MembershipService } from './services/memberships.js';
import { OpsService } from './services/ops.js';
import { ChatService } from './services/chat.js';
import { ReadService } from './services/reads.js';
import { RealtimeService } from './services/realtime.js';
import { NoteService } from './services/notes.js';
import { BriefFactsService } from './services/brief-facts.js';
import { BriefService } from './services/briefs.js';
import { ProjectContextService } from './services/project-context.js';
import { TaskProposalService } from './services/task-proposals.js';
import { Approvals, ReviewService } from './services/reviews.js';
import { CheckService, Checks } from './services/checks.js';
import { AgentReviewService } from './services/agent-reviews.js';
import { type StripeEventHandler, StripeEventService } from './services/stripe-events.js';
import { LedgerService, ledgerEventHandlers } from './services/ledger.js';
import { OperatorService } from './services/operator.js';
import { ReconciliationService } from './services/reconciliations.js';
import { PayoutAccountService, payoutAccountEventHandlers } from './services/payout-accounts.js';
import { MoneyService } from './services/money.js';
import { OfferService, offerEventHandlers } from './services/offers.js';
import { settleUpEventHandlers, SettleUpService } from './services/settle-ups.js';
import { CreditGranter } from './services/credit-granter.js';
import { CreditService } from './services/credits.js';
import { SecurityEventService } from './services/security-events.js';
import { PayoutService, payoutEventHandlers } from './services/payouts.js';
import { PledgeService, pledgeEventHandlers } from './services/pledges.js';
import { CollectionService, collectionEventHandlers } from './services/collection.js';
import { CampaignService } from './services/campaigns.js';
import { CancelRequestLapser } from './services/cancel-request-lapser.js';
import { CancelRequestService } from './services/cancel-requests.js';
import {
  ContributionCanceller,
  ContributionService,
  contributionEventHandlers,
} from './services/contributions.js';
import { CostLapser } from './services/cost-lapser.js';
import { CostHistory } from './services/cost-history.js';
import { CostReleaseService } from './services/cost-releases.js';
import { CostService } from './services/costs.js';
import { SubmissionService, TaskSubmissions } from './services/submissions.js';
import { TaskService, TaskUnassigner } from './services/tasks.js';
import { OutboxRelay } from './services/outbox-relay.js';
import { ReadinessService } from './services/readiness.js';
import { ProfileService } from './services/profiles.js';
import { ProjectService } from './services/projects.js';
import { UserSyncService } from './services/user-sync.js';

/**
 * The composition root: the one place that reads configuration, picks concrete implementations
 * (infra adapters, memory or Postgres repositories) and wires them into services, controllers and
 * jobs. Everything else receives its dependencies as arguments.
 */
export interface Container {
  readonly config: Config;
  readonly role: ProcessRole;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Traces and metrics (#59): exported over OTLP when configured, otherwise none. */
  readonly telemetry: Telemetry;
  /** Where unexpected errors are reported (#59): Sentry when configured, otherwise nowhere. */
  readonly errors: ErrorReporter;
  readonly unitOfWork: UnitOfWork;
  readonly readiness: ReadinessService;
  readonly jobs: JobQueue;
  /** Records domain events in the current unit of work (the transactional outbox). */
  readonly events: EventRecorder;
  /** Queues email in the current unit of work; a job sends it after the commit. */
  readonly email: EmailService;
  /** Signs requests in (Clerk, or `X-Dev-User` in development) and keeps Troupe's user records. */
  readonly identity: IdentityService;
  /** Follows profile changes and deletions reported by Clerk's webhooks. */
  readonly userSync: UserSyncService;
  /** Stripe's events (#36): webhook intake, the dispatcher the worker runs, and replays. */
  readonly stripeEvents: StripeEventService;
  /** Live event streams (#23). End them (`endAll`) before the HTTP server shuts down. */
  readonly realtime: RealtimeService;
  /** Status, alerts, the money check, and running failed work again (#59), for `pnpm ops:…`. */
  readonly operator: OperatorService;
  readonly app: OpenAPIHono<AppEnv>;
  /**
   * Starts the job queue; in the API, starts hearing realtime hints from other instances; and
   * where this process runs jobs (see `runsJobs`) registers their handlers and schedules and
   * starts the outbox relay. Call it once, before serving. Calling it again does nothing.
   */
  start(): Promise<void>;
  /** Releases resources (database pools, queues) in reverse order of creation. */
  close(): Promise<void>;
}

/**
 * The API serves requests and enqueues jobs; the worker runs them. A script, such as
 * `stripe:replay` (#36), does one thing and exits: it enqueues, and runs no jobs. All three build
 * the same container.
 */
export type ProcessRole = 'api' | 'worker' | 'script';

/** Replacements for tests and scripts. */
export interface ContainerOverrides {
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly logger?: Logger;
  /** Replaces the telemetry picked from configuration (OTLP or none), for tests. */
  readonly telemetry?: Telemetry;
  /** Replaces the error reporter picked from configuration (Sentry or none), for tests. */
  readonly errors?: ErrorReporter;
  /** Default `api`. */
  readonly role?: ProcessRole;
  /** How often an idle Postgres worker looks for jobs (default 2 seconds), for tests. */
  readonly jobPollingIntervalSeconds?: number;
  /** Replaces the event consumers in `EVENT_CONSUMERS`, for tests. */
  readonly eventConsumers?: readonly EventConsumer[];
  /** Replaces the sender picked from configuration (Resend or the log), for tests. */
  readonly emailSender?: EmailSender;
  /** Replaces the sign-in provider picked from configuration (Clerk or development), for tests. */
  readonly identityProvider?: IdentityProvider;
  /** How often idle realtime streams send a heartbeat (default 25 seconds), for tests. */
  readonly realtimeHeartbeatMs?: number;
  /** Replaces the brief writer picked from configuration (Claude or the template), for tests. */
  readonly briefWriter?: BriefWriter;
  /** Replaces Stripe's API (or its absence, without a key), for tests. */
  readonly payments?: Payments | null;
  /** Replaces the Stripe event handlers features register (#36), for tests. */
  readonly stripeEventHandlers?: readonly StripeEventHandler[];
}

/**
 * Whether this process runs jobs. The worker does; so does the API with memory data, since jobs
 * then live in its own memory and no worker can reach them, and with `RUN_WORKER`, on hosts that
 * have no worker service (#32). A script never does.
 */
export function runsJobs(config: Config, role: ProcessRole): boolean {
  if (role === 'script') return false;
  return role === 'worker' || config.data.driver === 'memory' || config.runWorker;
}

export function httpSettings(config: Config): HttpSettings {
  return {
    devRoutes: config.env !== 'production',
    signIn:
      config.auth.mode === 'dev'
        ? { mode: 'dev' }
        : { mode: 'clerk', publishableKey: config.auth.publishableKey },
    webOrigins: config.http.webOrigins,
    bodyLimitBytes: config.http.bodyLimitBytes,
    requestTimeoutMs: config.http.requestTimeoutMs,
    trustedProxies: config.http.trustedProxies,
    rateLimit: { limit: config.http.rateLimitPerMinute, windowMs: 60_000 },
    lookupRateLimit: { limit: LOOKUPS_PER_MINUTE, windowMs: 60_000 },
    pageRateLimit: { limit: PAGE_VIEWS_PER_MINUTE, windowMs: 60_000 },
    pledgeRateLimit: { limit: PLEDGES_PER_HOUR, windowMs: 60 * 60_000 },
    purchaseRateLimit: { limit: PURCHASES_PER_HOUR, windowMs: 60 * 60_000 },
    exportRateLimit: { limit: EXPORTS_PER_DAY, windowMs: 24 * 60 * 60_000 },
    privacyRateLimit: { limit: PRIVACY_REQUESTS_PER_HOUR, windowMs: 60 * 60_000 },
    agentRateLimit: { limit: config.http.agentRateLimitPerMinute, windowMs: 60_000 },
    idempotency: { ttlMs: IDEMPOTENCY_TTL_MS, leaseMs: IDEMPOTENCY_LEASE_MS },
  };
}

/** Creator searches and handle lookups one signed-in user may make per minute. */
export const LOOKUPS_PER_MINUTE = 60;

/**
 * How often one address may open project pages (#92): plenty for people, even many behind one
 * address, and a ceiling on anyone trying links.
 */
export const PAGE_VIEWS_PER_MINUTE = 60;

/**
 * How many pledges one address may open in an hour (#97): each makes a customer and a Checkout in
 * Stripe, so a backer pledging again, or a few behind one address, but not a script.
 */
export const PLEDGES_PER_HOUR = 10;
/** Exports of one's own data a person may ask for in a day (#58). */
export const EXPORTS_PER_DAY = 3;
/** Privacy requests by email, and confirmations, from one address in an hour (#58). */
export const PRIVACY_REQUESTS_PER_HOUR = 5;

/**
 * How many offers one address may start buying in an hour (#38): each opens a Checkout in Stripe,
 * so a buyer coming back for more, or a few behind one address, but not a script.
 */
export const PURCHASES_PER_HOUR = 20;

/** Responses to `Idempotency-Key` requests are replayed for a day. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;
/** A request that has not finished after this long counts as abandoned, and a retry may run. */
export const IDEMPOTENCY_LEASE_MS = 60_000;

/**
 * Where data lives. Repositories are built from this: memory repositories share the store,
 * Postgres repositories share the unit of work (which knows the current transaction).
 */
type Persistence =
  | { readonly kind: 'memory'; readonly store: MemoryStore; readonly unitOfWork: MemoryUnitOfWork }
  | {
      readonly kind: 'postgres';
      readonly database: PostgresDatabase;
      readonly unitOfWork: PostgresUnitOfWork;
    };

interface RequestSafetyStores {
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
}

/**
 * Stores behind the request-safety middleware. With Postgres they live in the database, so keys
 * and limits hold across every instance; they use the pool, never a request's unit of work.
 */
function createRequestSafetyStores(persistence: Persistence): RequestSafetyStores {
  if (persistence.kind === 'postgres') {
    const { db } = persistence.database;
    return {
      idempotencyStore: new PostgresIdempotencyStore(db),
      rateLimitStore: new PostgresRateLimitStore(db),
    };
  }
  return {
    idempotencyStore: new MemoryIdempotencyStore(),
    rateLimitStore: new MemoryRateLimitStore(),
  };
}

interface EventStores {
  readonly outbox: OutboxRepository;
  readonly processed: ProcessedEventRepository;
}

/** The outbox and the processed-event records, in the unit of work's database. */
function createEventStores(persistence: Persistence): EventStores {
  if (persistence.kind === 'postgres') {
    return {
      outbox: new PostgresOutboxRepository(persistence.unitOfWork),
      processed: new PostgresProcessedEventRepository(persistence.unitOfWork),
    };
  }
  const { store, unitOfWork } = persistence;
  return {
    outbox: new MemoryOutboxRepository(store, unitOfWork),
    processed: new MemoryProcessedEventRepository(store, unitOfWork),
  };
}

interface EmailStores {
  readonly emails: EmailRepository;
  readonly suppressions: EmailSuppressionRepository;
}

/** Emails and the suppression list, in the unit of work's database. */
function createEmailStores(persistence: Persistence): EmailStores {
  if (persistence.kind === 'postgres') {
    return {
      emails: new PostgresEmailRepository(persistence.unitOfWork),
      suppressions: new PostgresEmailSuppressionRepository(persistence.unitOfWork),
    };
  }
  const { store, unitOfWork } = persistence;
  return {
    emails: new MemoryEmailRepository(store, unitOfWork),
    suppressions: new MemoryEmailSuppressionRepository(store),
  };
}

/** Troupe's user records, in the unit of work's database. */
function createUserRepository(persistence: Persistence): UserRepository {
  if (persistence.kind === 'postgres') return new PostgresUserRepository(persistence.unitOfWork);
  return new MemoryUserRepository(persistence.store, persistence.unitOfWork);
}

/** Projects and who is in them, in the unit of work's database. */
function createProjectRepositories(persistence: Persistence): {
  projects: ProjectRepository;
  memberships: MembershipRepository;
} {
  if (persistence.kind === 'postgres') {
    return {
      projects: new PostgresProjectRepository(persistence.unitOfWork),
      memberships: new PostgresMembershipRepository(persistence.unitOfWork),
    };
  }
  return {
    projects: new MemoryProjectRepository(persistence.store, persistence.unitOfWork),
    memberships: new MemoryMembershipRepository(persistence.store),
  };
}

/** Applications to projects' roles (#93), in the unit of work's database. */
function createApplicationRepository(persistence: Persistence): ApplicationRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresApplicationRepository(persistence.unitOfWork);
  }
  return new MemoryApplicationRepository(persistence.store);
}

/** The owners' notes on applicants (#96), in the unit of work's database. */
function createApplicantNoteRepository(persistence: Persistence): ApplicantNoteRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresApplicantNoteRepository(persistence.unitOfWork);
  }
  return new MemoryApplicantNoteRepository(persistence.store);
}

/** The pitch and release kit (#52), in the unit of work's database. */
function createKitRepository(persistence: Persistence): KitRepository {
  if (persistence.kind === 'postgres') return new PostgresKitRepository(persistence.unitOfWork);
  return new MemoryKitRepository(persistence.store);
}

/** Deliveries (#33) and review policies, in the unit of work's database. */
function createSubmissionRepository(persistence: Persistence): SubmissionRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresSubmissionRepository(persistence.unitOfWork);
  }
  return new MemorySubmissionRepository(persistence.store);
}

/** Requests for teammates' Claude Code reviews, and the reviews (#35). */
function createAgentReviewRepository(persistence: Persistence): AgentReviewRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresAgentReviewRepository(persistence.unitOfWork);
  }
  return new MemoryAgentReviewRepository(persistence.store);
}

/** Invitations to projects, in the unit of work's database. */
function createInvitationRepository(persistence: Persistence): InvitationRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresInvitationRepository(persistence.unitOfWork);
  }
  return new MemoryInvitationRepository(persistence.store, persistence.unitOfWork);
}

/** Terms proposals, in the unit of work's database. */
function createTermsRepository(persistence: Persistence): TermsRepository {
  if (persistence.kind === 'postgres') return new PostgresTermsRepository(persistence.unitOfWork);
  return new MemoryTermsRepository(persistence.store, persistence.unitOfWork);
}

/** Agreements, in the unit of work's database. */
function createAgreementRepository(persistence: Persistence): AgreementRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresAgreementRepository(persistence.unitOfWork);
  }
  return new MemoryAgreementRepository(persistence.store, persistence.unitOfWork);
}

/** Each project's activity feed, in the unit of work's database. */
function createActivityRepository(persistence: Persistence): ActivityRepository {
  if (persistence.kind === 'postgres')
    return new PostgresActivityRepository(persistence.unitOfWork);
  return new MemoryActivityRepository(persistence.store);
}

/** Each project's board, in the unit of work's database. */
function createTaskRepository(persistence: Persistence): TaskRepository {
  if (persistence.kind === 'postgres') return new PostgresTaskRepository(persistence.unitOfWork);
  return new MemoryTaskRepository(persistence.store);
}

function createOpsRepository(persistence: Persistence): OpsRepository {
  if (persistence.kind === 'postgres') return new PostgresOpsRepository(persistence.unitOfWork);
  return new MemoryOpsRepository(persistence.store);
}

/** Tasks proposed from each project's chat, in the unit of work's database. */
function createTaskProposalRepository(persistence: Persistence): TaskProposalRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresTaskProposalRepository(persistence.unitOfWork);
  }
  return new MemoryTaskProposalRepository(persistence.store);
}

/** Notes on each project's tasks, in the unit of work's database. */
function createNoteRepository(persistence: Persistence): NoteRepository {
  if (persistence.kind === 'postgres') return new PostgresNoteRepository(persistence.unitOfWork);
  return new MemoryNoteRepository(persistence.store);
}

/** Briefs (#31), in the unit of work's database. */
function createBriefRepository(persistence: Persistence): BriefRepository {
  if (persistence.kind === 'postgres') return new PostgresBriefRepository(persistence.unitOfWork);
  return new MemoryBriefRepository(persistence.store);
}

/** Each project's open roles (#91), in the unit of work's database. */
function createRoleRepository(persistence: Persistence): RoleRepository {
  if (persistence.kind === 'postgres') return new PostgresRoleRepository(persistence.unitOfWork);
  return new MemoryRoleRepository(persistence.store);
}

/** Visits to project pages (#92), in the unit of work's database. */
function createPageVisitRepository(persistence: Persistence): PageVisitRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresPageVisitRepository(persistence.unitOfWork);
  }
  return new MemoryPageVisitRepository(persistence.store, persistence.unitOfWork);
}

/** Each project's chat channels and messages, in the unit of work's database. */
function createChatRepository(persistence: Persistence): ChatRepository {
  if (persistence.kind === 'postgres') return new PostgresChatRepository(persistence.unitOfWork);
  return new MemoryChatRepository(persistence.store);
}

/** Each member's read markers in each channel, in the unit of work's database. */
function createReadRepository(persistence: Persistence): ReadRepository {
  if (persistence.kind === 'postgres') return new PostgresReadRepository(persistence.unitOfWork);
  return new MemoryReadRepository(persistence.store);
}

/** Tickets to open realtime streams, in the unit of work's database. */
function createStreamTicketRepository(persistence: Persistence): StreamTicketRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresStreamTicketRepository(persistence.unitOfWork);
  }
  return new MemoryStreamTicketRepository(persistence.store);
}

/** Files, links and what they are attached to, in the unit of work's database. */
function createAssetRepository(persistence: Persistence): AssetRepository {
  if (persistence.kind === 'postgres') return new PostgresAssetRepository(persistence.unitOfWork);
  return new MemoryAssetRepository(persistence.store);
}

/** Each person's notifications and their choice of them, in the unit of work's database. */
function createNotificationRepository(persistence: Persistence): NotificationRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresNotificationRepository(persistence.unitOfWork);
  }
  return new MemoryNotificationRepository(persistence.store);
}

/** Agent tokens (#26), by their hash only, in the unit of work's database. */
function createAgentToolCallRepository(persistence: Persistence): AgentToolCallRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresAgentToolCallRepository(persistence.unitOfWork);
  }
  return new MemoryAgentToolCallRepository(persistence.store);
}

/** Agent sessions (#30), in the unit of work's database. */
function createAgentSessionRepository(persistence: Persistence): AgentSessionRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresAgentSessionRepository(persistence.unitOfWork);
  }
  return new MemoryAgentSessionRepository(persistence.store, persistence.unitOfWork);
}

function createAgentTokenRepository(persistence: Persistence): AgentTokenRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresAgentTokenRepository(persistence.unitOfWork);
  }
  return new MemoryAgentTokenRepository(persistence.store);
}

/**
 * The pepper agent tokens are hashed with: the configured one, or, outside production (where it
 * is required), one made now, so tokens made by this process stop working when it stops.
 */
function agentTokenPepper(config: Config, role: ProcessRole, logger: Logger): string {
  const configured = config.agentTokens.pepper;
  if (configured !== null) return configured.reveal();
  if (role === 'api') {
    logger.warn(
      {},
      'AGENT_TOKEN_PEPPER is not set: agent tokens made now stop working when the API restarts',
    );
  }
  return randomBytes(32).toString('base64url');
}

/** Where files are kept (#24), and the API routes the local driver's signed URLs point at. */
interface FileStorage {
  readonly storage: ObjectStorage;
  /** The local driver's upload and download routes; null for a bucket, which serves its own. */
  readonly localFiles: LocalObjectEndpoints | null;
  close(): Promise<void>;
}

/**
 * An S3-compatible bucket (R2, S3), or in development a folder whose signed URLs are the API's own.
 * With `STORAGE_DRIVER=none`, nothing: uploads answer 503 while links still work (#32).
 */
function createFileStorage(config: Config, clock: Clock): FileStorage {
  const { storage } = config;
  if (storage.driver === 'none') {
    return { storage: new NoObjectStorage(), localFiles: null, close: () => Promise.resolve() };
  }
  if (storage.driver === 's3') {
    const bucket = new S3ObjectStorage({
      endpoint: storage.endpoint,
      region: storage.region,
      bucket: storage.bucket,
      accessKeyId: storage.accessKeyId,
      secretAccessKey: storage.secretAccessKey.reveal(),
      forcePathStyle: storage.forcePathStyle,
      clock,
    });
    return {
      storage: bucket,
      localFiles: null,
      close: () => {
        bucket.close();
        return Promise.resolve();
      },
    };
  }
  const folder = new LocalObjectStorage({
    dir: storage.dir,
    publicUrl: config.http.publicApiUrl,
    clock,
  });
  return { storage: folder, localFiles: folder, close: () => Promise.resolve() };
}

/** Webhook deliveries already handled, in the unit of work's database. */
function createProcessedWebhookRepository(persistence: Persistence): ProcessedWebhookRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresProcessedWebhookRepository(persistence.unitOfWork);
  }
  return new MemoryProcessedWebhookRepository(persistence.store, persistence.unitOfWork);
}

/** Stripe events (#36), in the unit of work's database. */
function createStripeEventRepository(persistence: Persistence): StripeEventRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresStripeEventRepository(persistence.unitOfWork);
  }
  return new MemoryStripeEventRepository(persistence.store, persistence.unitOfWork);
}

function createIncomeRepository(persistence: Persistence): IncomeRepository {
  if (persistence.kind === 'postgres') return new PostgresIncomeRepository(persistence.unitOfWork);
  return new MemoryIncomeRepository(persistence.store, persistence.unitOfWork);
}

function createLedgerRepository(persistence: Persistence): LedgerRepository {
  if (persistence.kind === 'postgres') return new PostgresLedgerRepository(persistence.unitOfWork);
  return new MemoryLedgerRepository(persistence.store, persistence.unitOfWork);
}

function createPayoutAccountRepository(persistence: Persistence): PayoutAccountRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresPayoutAccountRepository(persistence.unitOfWork);
  }
  return new MemoryPayoutAccountRepository(persistence.store, persistence.unitOfWork);
}

function createPayoutRepositories(persistence: Persistence): {
  readonly payouts: PayoutRepository;
  readonly transfers: TransferRepository;
  readonly unwinds: PayoutUnwindRepository;
} {
  if (persistence.kind === 'postgres') {
    return {
      payouts: new PostgresPayoutRepository(persistence.unitOfWork),
      transfers: new PostgresTransferRepository(persistence.unitOfWork),
      unwinds: new PostgresPayoutUnwindRepository(persistence.unitOfWork),
    };
  }
  return {
    payouts: new MemoryPayoutRepository(persistence.store, persistence.unitOfWork),
    transfers: new MemoryTransferRepository(persistence.store, persistence.unitOfWork),
    unwinds: new MemoryPayoutUnwindRepository(persistence.store, persistence.unitOfWork),
  };
}

function createCampaignRepository(persistence: Persistence): CampaignRepository {
  if (persistence.kind === 'postgres')
    return new PostgresCampaignRepository(persistence.unitOfWork);
  return new MemoryCampaignRepository(persistence.store, persistence.unitOfWork);
}

function createOfferRepository(persistence: Persistence): OfferRepository {
  if (persistence.kind === 'postgres') return new PostgresOfferRepository(persistence.unitOfWork);
  return new MemoryOfferRepository(persistence.store, persistence.unitOfWork);
}

function createPurchaseRepository(persistence: Persistence): PurchaseRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresPurchaseRepository(persistence.unitOfWork);
  }
  return new MemoryPurchaseRepository(persistence.store, persistence.unitOfWork);
}

function createSettleUpRepository(persistence: Persistence): SettleUpRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresSettleUpRepository(persistence.unitOfWork);
  }
  return new MemorySettleUpRepository(persistence.store, persistence.unitOfWork);
}

function createCreditRepository(persistence: Persistence): CreditRepository {
  if (persistence.kind === 'postgres') return new PostgresCreditRepository(persistence.unitOfWork);
  return new MemoryCreditRepository(persistence.store, persistence.unitOfWork);
}

function createSecurityEventRepository(persistence: Persistence): SecurityEventRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresSecurityEventRepository(persistence.unitOfWork);
  }
  return new MemorySecurityEventRepository(persistence.store, persistence.unitOfWork);
}

function createCancelRequestRepository(persistence: Persistence): CancelRequestRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresCancelRequestRepository(persistence.unitOfWork);
  }
  return new MemoryCancelRequestRepository(persistence.store, persistence.unitOfWork);
}

function createCostRepository(persistence: Persistence): CostRepository {
  if (persistence.kind === 'postgres') return new PostgresCostRepository(persistence.unitOfWork);
  return new MemoryCostRepository(persistence.store, persistence.unitOfWork);
}

function createCostChangeRepository(persistence: Persistence): CostChangeRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresCostChangeRepository(persistence.unitOfWork);
  }
  return new MemoryCostChangeRepository(persistence.store, persistence.unitOfWork);
}

function createContributionRepository(persistence: Persistence): ContributionRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresContributionRepository(persistence.unitOfWork);
  }
  return new MemoryContributionRepository(persistence.store, persistence.unitOfWork);
}

function createShipByWarningRepository(persistence: Persistence): ShipByWarningRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresShipByWarningRepository(persistence.unitOfWork);
  }
  return new MemoryShipByWarningRepository(persistence.store, persistence.unitOfWork);
}

function createDataExportRepository(persistence: Persistence): DataExportRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresDataExportRepository(persistence.unitOfWork);
  }
  return new MemoryDataExportRepository(persistence.store, persistence.unitOfWork);
}

function createPrivacyRequestRepository(persistence: Persistence): PrivacyRequestRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresPrivacyRequestRepository(persistence.unitOfWork);
  }
  return new MemoryPrivacyRequestRepository(persistence.store, persistence.unitOfWork);
}

function createPledgeRepository(persistence: Persistence): PledgeRepository {
  if (persistence.kind === 'postgres') return new PostgresPledgeRepository(persistence.unitOfWork);
  return new MemoryPledgeRepository(persistence.store, persistence.unitOfWork);
}

function createReconciliationRepository(persistence: Persistence): ReconciliationRepository {
  if (persistence.kind === 'postgres') {
    return new PostgresReconciliationRepository(persistence.unitOfWork);
  }
  return new MemoryReconciliationRepository(persistence.store);
}

/**
 * Stripe's webhooks (#36), each endpoint with its own signing secret. Without a key Stripe is off,
 * and both endpoints refuse every delivery, as does an endpoint whose secret is not set.
 */
export function createPaymentWebhooks(config: Config): PaymentWebhooks {
  return new StripeWebhookReceiver({
    platform: config.stripe?.webhookSecret?.reveal() ?? null,
    connect: config.stripe?.connectWebhookSecret?.reveal() ?? null,
  });
}

/** Stripe's API, in test mode, when a key is configured; otherwise none, and payments are off. */
export function createPayments(config: Config): Payments | null {
  if (config.stripe === null) return null;
  return new StripePayments({ secretKey: config.stripe.secretKey.reveal() });
}

/**
 * What each feature does with Stripe's events: features register their handlers here, the ledger
 * first (#39), then payout accounts (#37), pledges (#97), collecting them (#98), contributions to
 * costs (#43), payouts (#40) and settle-ups (#100). An event no handler takes is stored and
 * ignored.
 */
export function stripeEventHandlers(services: {
  readonly ledger: LedgerService;
  readonly payoutAccounts: PayoutAccountService;
  readonly pledges: PledgeService;
  readonly collection: CollectionService;
  readonly contributions: ContributionService;
  readonly payouts: PayoutService;
  readonly settleUps: SettleUpService;
  readonly offers: OfferService;
}): StripeEventHandler[] {
  return [
    ...ledgerEventHandlers(services.ledger),
    ...payoutAccountEventHandlers(services.payoutAccounts),
    ...pledgeEventHandlers(services.pledges),
    ...collectionEventHandlers(services.collection),
    ...contributionEventHandlers(services.contributions),
    ...payoutEventHandlers(services.payouts),
    ...settleUpEventHandlers(services.settleUps),
    ...offerEventHandlers(services.offers),
  ];
}

/**
 * Clerk's webhooks when a signing secret is configured (always in production). Otherwise none,
 * and every delivery is refused.
 */
export function createIdentityWebhooks(config: Config): IdentityWebhooks | null {
  if (config.auth.mode !== 'clerk' || config.auth.webhookSigningSecret === null) return null;
  return new ClerkWebhookReceiver({ signingSecret: config.auth.webhookSigningSecret.reveal() });
}

/**
 * Clerk (always in production), trusting sessions from the web app's origins; otherwise
 * development sign-in with the `X-Dev-User` header.
 */
export function createIdentityProvider(config: Config): IdentityProvider {
  if (config.auth.mode === 'clerk') {
    return new ClerkIdentityProvider({
      secretKey: config.auth.secretKey.reveal(),
      jwtKey: config.auth.jwtKey,
      authorizedParties: config.http.webOrigins,
    });
  }
  return new DevIdentityProvider();
}

/**
 * Resend with `EMAIL_MODE=resend` (the default with a key, and in production); otherwise emails go
 * to the log. With email disabled, nothing is queued, so the sender is never called.
 */
export function createEmailSender(config: Config, logger: Logger): EmailSender {
  const { mode, resendApiKey, from } = config.email;
  if (mode === 'resend' && resendApiKey) {
    return new ResendEmailSender({ apiKey: resendApiKey.reveal(), from });
  }
  return new ConsoleEmailSender(logger);
}

/**
 * Says at start what a deployment left out on purpose (#32): with no email or no file storage,
 * Troupe still runs, and people need another way to get an invitation's link or share a file.
 */
function warnAboutTurnedOffFeatures(config: Config, logger: Logger): void {
  if (config.email.mode === 'disabled') {
    logger.warn(
      {},
      'EMAIL_MODE=disabled: Troupe sends no email; owners get each invitation link to share',
    );
  }
  if (config.storage.driver === 'none') {
    logger.warn(
      {},
      'STORAGE_DRIVER=none: uploads answer 503 storage_not_configured; links still work',
    );
  }
  if (config.stripe !== null && config.stripe.webhookSecret === null) {
    logger.warn({}, 'STRIPE_WEBHOOK_SECRET is not set: /api/webhooks/stripe refuses every event');
  }
  if (config.stripe !== null && config.stripe.connectWebhookSecret === null) {
    logger.warn(
      {},
      'STRIPE_CONNECT_WEBHOOK_SECRET is not set: /api/webhooks/stripe/connect refuses every event',
    );
  }
}

/**
 * Claude words briefs when an Anthropic API key is configured; otherwise the template does. Only
 * the worker writes briefs, but every process builds the same writer.
 */
export function createBriefWriter(
  config: Config,
  unitOfWork: UnitOfWork,
  logger: Logger,
): BriefWriter {
  if (config.anthropic === null) return new TemplateBriefWriter();
  const { apiKey, model } = config.anthropic;
  logger.debug({ model }, 'briefs are worded by Claude');
  return new ClaudeBriefWriter({
    client: anthropicBriefClient({ apiKey: apiKey.reveal() }),
    model,
    unitOfWork,
  });
}

/** A job queue the container starts and stops, and an operator looks into (#59). */
interface ManagedJobQueue extends JobQueue, JobFailures {
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Jobs live in Postgres through pg-boss when the data does, otherwise in this process. Either way
 * a job enqueued inside a unit of work only exists once the unit commits.
 */
function createJobQueue(
  config: Config,
  role: ProcessRole,
  persistence: Persistence,
  queues: readonly QueueSpec[],
  deps: {
    readonly clock: Clock;
    readonly ids: IdGenerator;
    readonly logger: Logger;
    readonly telemetry: Telemetry;
    readonly errors: ErrorReporter;
  },
  pollingIntervalSeconds: number | undefined,
): ManagedJobQueue {
  if (persistence.kind === 'postgres' && config.data.driver === 'postgres') {
    const { unitOfWork } = persistence;
    return new PgBossJobQueue({
      url: config.data.directUrl.reveal(),
      logger: deps.logger,
      telemetry: deps.telemetry,
      errors: deps.errors,
      queues,
      role,
      pollingIntervalSeconds,
      transaction: () => unitOfWork.currentClient(),
    });
  }
  return new MemoryJobQueue({ ...deps, queues, unitOfWork: persistence.unitOfWork });
}

/**
 * Realtime hints (#23) go through Postgres when the data does, reaching every instance; otherwise
 * they stay in this process, which then relays too.
 */
function createRealtimeHub(config: Config, persistence: Persistence, logger: Logger): RealtimeHub {
  if (persistence.kind === 'postgres' && config.data.driver === 'postgres') {
    return new PostgresRealtimeHub({
      db: persistence.database.db,
      listenUrl: config.data.directUrl.reveal(),
      logger,
    });
  }
  return new MemoryRealtimeHub(logger);
}

/** How long closing waits for error reports still being sent. */
const ERROR_FLUSH_TIMEOUT_MS = 2_000;

/**
 * Traces and metrics (#59), exported over OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Without
 * it there is none, and nothing leaves the process.
 */
function createTelemetry(config: Config, role: ProcessRole, logger: Logger): OtelTelemetry | null {
  if (config.telemetry === null) return null;
  const { endpoint, headers } = config.telemetry;
  return createOtlpTelemetry({
    endpoint,
    headers: headers === null ? {} : parseOtlpHeaders(headers.reveal()),
    serviceName: `troupe-${role}`,
    logger,
  });
}

/** Sentry when `SENTRY_DSN` is set (#59); otherwise unexpected errors are only logged. */
function createErrorReporter(
  config: Config,
  role: ProcessRole,
  deps: { readonly logger: Logger; readonly clock: Clock; readonly telemetry: Telemetry },
): ErrorReporter {
  if (config.ops.sentryDsn === null) return NO_ERROR_REPORTER;
  return new SentryReporter({
    dsn: config.ops.sentryDsn.reveal(),
    environment: config.env,
    role,
    ...deps,
  });
}

/** Stripe's API with every call a span (#59), when there is telemetry. */
function tracedPayments(payments: Payments | null, telemetry: Telemetry): Payments | null {
  if (payments === null || telemetry === NO_TELEMETRY) return payments;
  return traced(payments, 'stripe', telemetry);
}

function createPersistence(config: Config, logger: Logger, telemetry: Telemetry): Persistence {
  if (config.data.driver === 'postgres') {
    const database = createPostgresDatabase({ url: config.data.url.reveal(), logger, telemetry });
    return { kind: 'postgres', database, unitOfWork: new PostgresUnitOfWork(database.db, logger) };
  }
  const store = new MemoryStore();
  return { kind: 'memory', store, unitOfWork: new MemoryUnitOfWork(store, logger) };
}

export function createContainer(config: Config, overrides: ContainerOverrides = {}): Container {
  const role = overrides.role ?? 'api';
  const clock = overrides.clock ?? systemClock;
  const ids = overrides.ids ?? new UuidV7Generator();
  const logger =
    overrides.logger ??
    createPinoLogger({ level: config.logLevel, base: { service: appInfo.name, env: config.env } });
  // The API serves uploads and invitations, so it says what is off; the worker need not repeat it.
  if (role === 'api') warnAboutTurnedOffFeatures(config, logger);

  // Adapters push their readiness checks and their cleanup here as they are added (#5 onwards).
  const healthChecks: HealthCheck[] = [];
  const closers: (() => Promise<void>)[] = [];

  // Closers run in reverse: telemetry is shut down last, so the spans of everything before it are
  // sent, and error reports go out just before it.
  const otlp = overrides.telemetry === undefined ? createTelemetry(config, role, logger) : null;
  if (otlp !== null) closers.push(() => otlp.shutdown());
  const telemetry = overrides.telemetry ?? otlp ?? NO_TELEMETRY;
  const errors =
    overrides.errors ?? createErrorReporter(config, role, { logger, clock, telemetry });
  closers.push(() => errors.flush(ERROR_FLUSH_TIMEOUT_MS));

  const persistence = createPersistence(config, logger, telemetry);
  if (persistence.kind === 'postgres') {
    healthChecks.push(persistence.database.healthCheck);
    closers.push(() => persistence.database.close());
  }

  const { idempotencyStore, rateLimitStore } = createRequestSafetyStores(persistence);

  // Closers run in reverse, so the queue stops (and running jobs finish) before the pool closes.
  const consumers = overrides.eventConsumers ?? EVENT_CONSUMERS;
  const jobList = jobsWith(consumers);
  const jobs = createJobQueue(
    config,
    role,
    persistence,
    queueSpecs(jobList),
    { clock, ids, logger, telemetry, errors },
    overrides.jobPollingIntervalSeconds,
  );
  closers.push(() => jobs.stop());

  const { unitOfWork } = persistence;
  const { outbox, processed } = createEventStores(persistence);
  const events = new EventRecorder({ outbox, ids, clock, telemetry });
  const consumption = new EventConsumption({ unitOfWork, outbox, processed, clock, logger });
  const { emails, suppressions } = createEmailStores(persistence);
  const email = new EmailService({
    unitOfWork,
    emails,
    suppressions,
    jobs,
    sender: overrides.emailSender ?? createEmailSender(config, logger),
    clock,
    ids,
    logger,
    keepContent: config.env !== 'production',
    disabled: config.email.mode === 'disabled',
  });
  const users = createUserRepository(persistence);
  const identityProvider = overrides.identityProvider ?? createIdentityProvider(config);
  const identity = new IdentityService({
    unitOfWork,
    users,
    provider: identityProvider,
    clock,
    ids,
    logger,
  });
  const processedWebhooks = createProcessedWebhookRepository(persistence);
  const identityWebhooks = createIdentityWebhooks(config);
  if (config.auth.mode === 'clerk' && identityWebhooks === null) {
    logger.warn({}, 'Clerk webhooks are refused until CLERK_WEBHOOK_SIGNING_SECRET is set');
  }
  const userSync = new UserSyncService({
    unitOfWork,
    users,
    processedWebhooks,
    events,
    webhooks: identityWebhooks,
    clock,
    ids,
    logger,
  });
  const projectRepositories = createProjectRepositories(persistence);
  const incomeRepository = createIncomeRepository(persistence);
  const ledgerRepository = createLedgerRepository(persistence);
  const applicationRepository = createApplicationRepository(persistence);
  const profiles = new ProfileService({
    unitOfWork,
    users,
    memberships: projectRepositories.memberships,
    applications: applicationRepository,
    clock,
    logger,
  });
  const authz = new Authz(projectRepositories);
  const refCodes = new RandomRefCodes();
  const projects = new ProjectService({
    unitOfWork,
    ...projectRepositories,
    income: incomeRepository,
    users,
    authz,
    events,
    ids,
    refCodes,
    clock,
    logger,
  });
  const termsRepository = createTermsRepository(persistence);
  const proposals = new ProposalCanceller({ terms: termsRepository, events, clock });
  const cancelRequestRepository = createCancelRequestRepository(persistence);
  const cancelLapser = new CancelRequestLapser({
    cancelRequests: cancelRequestRepository,
    events,
    clock,
  });
  const costRepository = createCostRepository(persistence);
  const contributionRepository = createContributionRepository(persistence);
  const costHistory = new CostHistory({ changes: createCostChangeRepository(persistence), ids });
  const contributionCanceller = new ContributionCanceller({
    costs: costRepository,
    contributions: contributionRepository,
    jobs,
    history: costHistory,
  });
  const costLapser = new CostLapser({
    costs: costRepository,
    canceller: contributionCanceller,
    events,
    clock,
  });
  const agreementRepository = createAgreementRepository(persistence);
  const campaignRepository = createCampaignRepository(persistence);
  const offerRepository = createOfferRepository(persistence);
  const purchaseRepository = createPurchaseRepository(persistence);
  const settleUpRepository = createSettleUpRepository(persistence);
  const pledgeRepository = createPledgeRepository(persistence);
  const roleRepository = createRoleRepository(persistence);
  const taskRepository = createTaskRepository(persistence);
  const submissionRepository = createSubmissionRepository(persistence);
  const creditRepository = createCreditRepository(persistence);
  const checks = new Checks({
    submissions: submissionRepository,
    tasks: taskRepository,
    projects: projectRepositories.projects,
    agreements: agreementRepository,
  });
  const approvals = new Approvals({
    submissions: submissionRepository,
    tasks: taskRepository,
    memberships: projectRepositories.memberships,
    checks,
    events,
    clock,
    logger,
  });
  const terms = new TermsService({
    unitOfWork,
    terms: termsRepository,
    memberships: projectRepositories.memberships,
    roles: roleRepository,
    campaigns: campaignRepository,
    offers: offerRepository,
    authz,
    events,
    agreements: new AgreementRecorder({
      agreements: agreementRepository,
      memberships: projectRepositories.memberships,
      events,
      ids,
      approvals,
      cancelRequests: cancelLapser,
      costs: costLapser,
    }),
    ids,
    clock,
    logger,
  });
  const agreements = new AgreementService({ agreements: agreementRepository, authz });
  const activity = new ActivityService({
    activities: createActivityRepository(persistence),
    projects: projectRepositories.projects,
    users,
    authz,
  });
  const lifecycle = new LifecycleService({
    unitOfWork,
    ...projectRepositories,
    agreements: agreementRepository,
    authz,
    proposals,
    cancelRequests: cancelLapser,
    costs: costLapser,
    credits: new CreditGranter({
      credits: creditRepository,
      memberships: projectRepositories.memberships,
      users,
      roles: roleRepository,
      submissions: submissionRepository,
      agreements: agreementRepository,
      events,
      ids,
      clock,
    }),
    events,
    clock,
    logger,
  });
  // Links in emails open the first web origin: the web app's own.
  const webUrl = config.http.webOrigins[0] ?? 'http://localhost:5173';
  const credits = new CreditService({
    unitOfWork,
    credits: creditRepository,
    ledger: ledgerRepository,
    projects: projectRepositories.projects,
    webUrl,
    users,
    memberships: projectRepositories.memberships,
    applications: applicationRepository,
    clock,
    logger,
  });
  const securityEventRepository = createSecurityEventRepository(persistence);
  const securityEvents = new SecurityEventService({
    unitOfWork,
    securityEvents: securityEventRepository,
    users,
    logger,
  });
  const opsRepository = createOpsRepository(persistence);
  const taskSubmissions = new TaskSubmissions({
    submissions: submissionRepository,
    tasks: taskRepository,
    events,
    clock,
    logger,
  });
  const tasks = new TaskService({
    unitOfWork,
    tasks: taskRepository,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    authz,
    events,
    submissions: taskSubmissions,
    ids,
    clock,
    logger,
  });
  const ops = new OpsService({
    unitOfWork,
    tasks: taskRepository,
    ops: opsRepository,
    memberships: projectRepositories.memberships,
    authz,
    events,
    ids,
    clock,
    logger,
  });
  const files = createFileStorage(config, clock);
  closers.push(() => files.close());
  const assetRepository = createAssetRepository(persistence);
  const assets = new AssetService({
    unitOfWork,
    assets: assetRepository,
    tasks: taskRepository,
    storage: files.storage,
    authz,
    events,
    ids,
    clock,
    logger,
  });
  const submissions = new SubmissionService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    tasks: taskRepository,
    assets: assetRepository,
    memberships: projectRepositories.memberships,
    users,
    approvals,
    events,
    ids,
    clock,
    logger,
  });
  const reviews = new ReviewService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    tasks: taskRepository,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    users,
    checks,
    approvals,
    events,
    ids,
    clock,
    logger,
  });
  const checkService = new CheckService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    tasks: taskRepository,
    users,
    checks,
    approvals,
    events,
    clock,
    logger,
  });
  const agentReviews = new AgentReviewService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    agentReviews: createAgentReviewRepository(persistence),
    tasks: taskRepository,
    users,
    events,
    ids,
    clock,
    logger,
  });
  const chatRepository = createChatRepository(persistence);
  const chat = new ChatService({
    unitOfWork,
    chat: chatRepository,
    tasks: taskRepository,
    assets: assetRepository,
    memberships: projectRepositories.memberships,
    projects: projectRepositories.projects,
    users,
    authz,
    events,
    ids,
    clock,
    logger,
  });
  const agentWork = new AgentWorkService({
    unitOfWork,
    authz,
    tasks: taskRepository,
    projects: projectRepositories.projects,
    agreements: agreementRepository,
    board: tasks,
    chat,
    assets,
    ops,
  });
  const taskProposalRepository = createTaskProposalRepository(persistence);
  const taskProposals = new TaskProposalService({
    unitOfWork,
    authz,
    proposals: taskProposalRepository,
    tasks: taskRepository,
    chat: chatRepository,
    memberships: projectRepositories.memberships,
    board: tasks,
    notices: chat,
    events,
    ids,
    clock,
    logger,
  });
  const notes = new NoteService({
    unitOfWork,
    authz,
    notes: createNoteRepository(persistence),
    tasks: taskRepository,
    users,
    events,
    ids,
    clock,
    logger,
  });
  const briefs = new BriefService({
    unitOfWork,
    authz,
    briefs: createBriefRepository(persistence),
    projects: projectRepositories.projects,
    memberships: projectRepositories.memberships,
    facts: new BriefFactsService({
      memberships: projectRepositories.memberships,
      tasks: taskRepository,
      proposals: taskProposalRepository,
      terms: termsRepository,
    }),
    writer: overrides.briefWriter ?? createBriefWriter(config, unitOfWork, logger),
    chat,
    jobs,
    rateLimits: rateLimitStore,
    ids,
    clock,
    logger,
  });
  const projectContext = new ProjectContextService({
    authz,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    tasks: taskRepository,
  });
  const reads = new ReadService({
    unitOfWork,
    reads: createReadRepository(persistence),
    chat: chatRepository,
    authz,
    clock,
  });
  const payoutAccountRepository = createPayoutAccountRepository(persistence);
  const members = new MembershipService({
    unitOfWork,
    ...projectRepositories,
    agreements: agreementRepository,
    payoutAccounts: payoutAccountRepository,
    authz,
    events,
    proposals,
    cancelRequests: cancelLapser,
    costs: costLapser,
    tasks: new TaskUnassigner({
      tasks: taskRepository,
      ops: opsRepository,
      events,
      submissions: taskSubmissions,
      clock,
    }),
    approvals,
    clock,
    logger,
  });
  const pageVisits = createPageVisitRepository(persistence);
  const pages = new ProjectPageService({
    unitOfWork,
    projects: projectRepositories.projects,
    visits: pageVisits,
    authz,
    events,
    clock,
    logger,
    webUrl,
  });
  const roles = new RoleService({
    unitOfWork,
    roles: roleRepository,
    authz,
    events,
    ids,
    clock,
    logger,
  });
  const publicPages = new PublicPageService({
    unitOfWork,
    ...projectRepositories,
    roles: roleRepository,
    visits: pageVisits,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    offers: offerRepository,
    purchases: purchaseRepository,
    clock,
  });
  const applications = new ApplicationService({
    unitOfWork,
    applications: applicationRepository,
    assets: assetRepository,
    ...projectRepositories,
    roles: roleRepository,
    users,
    storage: files.storage,
    authz,
    events,
    proposals,
    ids,
    refCodes,
    clock,
    logger,
  });
  const applicantNotes = new ApplicantNoteService({
    unitOfWork,
    authz,
    notes: createApplicantNoteRepository(persistence),
    applications: applicationRepository,
    users,
    events,
    ids,
    clock,
    logger,
  });
  const kits = new KitService({
    unitOfWork,
    authz,
    kits: createKitRepository(persistence),
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    pageVisits,
    applications: applicationRepository,
    pledges: pledgeRepository,
    events,
    clock,
    logger,
    webUrl,
  });
  const invitationRepository = createInvitationRepository(persistence);
  const invitations = new InvitationService({
    unitOfWork,
    ...projectRepositories,
    invitations: invitationRepository,
    users,
    authz,
    events,
    proposals,
    email,
    ids,
    refCodes,
    clock,
    logger,
    webUrl,
  });
  const notificationRepository = createNotificationRepository(persistence);
  const notifications = new NotificationService({
    unitOfWork,
    notifications: notificationRepository,
    users,
    ...projectRepositories,
    invitations: invitationRepository,
    terms: termsRepository,
    applications: applicationRepository,
    cancelRequests: cancelRequestRepository,
    events,
    email,
    ids,
    clock,
    logger,
    webUrl,
  });
  const agentTokenRepository = createAgentTokenRepository(persistence);
  const agentTokens = new AgentTokenService({
    unitOfWork,
    agentTokens: agentTokenRepository,
    users,
    projects: projectRepositories.projects,
    authz,
    events,
    secrets: new AgentTokenSecrets(agentTokenPepper(config, role, logger)),
    ids,
    clock,
    logger,
  });
  const agentToolCallRepository = createAgentToolCallRepository(persistence);
  const agentActivity = new AgentActivityService({
    unitOfWork,
    authz,
    sessions: createAgentSessionRepository(persistence),
    tasks: taskRepository,
    users,
    ids,
    clock,
  });
  const agentCalls = new AgentCallService({
    unitOfWork,
    agentToolCalls: agentToolCallRepository,
    activity: agentActivity,
    ids,
    clock,
    logger,
    telemetry,
    errors,
  });
  const streamTickets = createStreamTicketRepository(persistence);
  // Every call to Stripe is a span (#59).
  const payments = tracedPayments(
    overrides.payments === undefined ? createPayments(config) : overrides.payments,
    telemetry,
  );
  const ledger = new LedgerService({
    unitOfWork,
    authz,
    projects: projectRepositories.projects,
    agreements: agreementRepository,
    income: incomeRepository,
    ledger: ledgerRepository,
    pledges: pledgeRepository,
    payments,
    jobs,
    events,
    ids,
    clock,
    logger,
  });
  const reconciliationRepository = createReconciliationRepository(persistence);
  const reconciliations = new ReconciliationService({
    unitOfWork,
    authz,
    ledger,
    income: incomeRepository,
    reconciliations: reconciliationRepository,
    projects: projectRepositories.projects,
    payments,
    events,
    ids,
    clock,
    logger,
  });
  const payoutAccounts = new PayoutAccountService({
    unitOfWork,
    payoutAccounts: payoutAccountRepository,
    users,
    projects: projectRepositories.projects,
    agreements: agreementRepository,
    payments,
    events,
    clock,
    logger,
    webUrl,
  });
  const pledges = new PledgeService({
    unitOfWork,
    ...projectRepositories,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    payments,
    email,
    jobs,
    events,
    ids,
    clock,
    logger,
    webUrl,
  });
  const collection = new CollectionService({
    unitOfWork,
    projects: projectRepositories.projects,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    incomes: incomeRepository,
    payments,
    checkouts: pledges,
    email,
    jobs,
    events,
    clock,
    logger,
    webUrl,
  });
  const campaigns = new CampaignService({
    unitOfWork,
    authz,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    terms: termsRepository,
    payments,
    collection,
    events,
    ids,
    clock,
    logger,
  });
  const cancelRequests = new CancelRequestService({
    unitOfWork,
    authz,
    ...projectRepositories,
    campaigns: campaignRepository,
    agreements: agreementRepository,
    ledger: ledgerRepository,
    cancelRequests: cancelRequestRepository,
    lapser: cancelLapser,
    costs: costLapser,
    jobs,
    warnings: createShipByWarningRepository(persistence),
    proposals,
    ids,
    events,
    clock,
    logger,
  });
  const costs = new CostService({
    unitOfWork,
    authz,
    costs: costRepository,
    tasks: taskRepository,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    maxCents: config.costs.maxCents,
    contributions: contributionRepository,
    canceller: contributionCanceller,
    jobs,
    history: costHistory,
    assets: assetRepository,
    ids,
    events,
    clock,
    logger,
  });
  const contributions = new ContributionService({
    unitOfWork,
    costs: costRepository,
    contributions: contributionRepository,
    projects: projectRepositories.projects,
    ledger: ledgerRepository,
    payments,
    jobs,
    history: costHistory,
    ids,
    events,
    clock,
    logger,
    webUrl,
  });
  const costReleases = new CostReleaseService({
    unitOfWork,
    costs: costRepository,
    contributions: contributionRepository,
    projects: projectRepositories.projects,
    payoutAccounts: payoutAccountRepository,
    ledger: ledgerRepository,
    lapser: costLapser,
    history: costHistory,
    payments,
    jobs,
    ids,
    events,
    clock,
    logger,
  });
  const payoutRepositories = createPayoutRepositories(persistence);
  const payouts = new PayoutService({
    unitOfWork,
    authz,
    projects: projectRepositories.projects,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    submissions: submissionRepository,
    costs: costRepository,
    ledger: ledgerRepository,
    ...payoutRepositories,
    payoutAccounts: payoutAccountRepository,
    payments,
    jobs,
    ids,
    events,
    clock,
    logger,
  });
  const money = new MoneyService({
    authz,
    projects: projectRepositories.projects,
    memberships: projectRepositories.memberships,
    users,
    agreements: agreementRepository,
    ledger: ledgerRepository,
    costs: costRepository,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    ...payoutRepositories,
    settleUps: settleUpRepository,
    previews: payouts,
  });
  const offers = new OfferService({
    unitOfWork,
    authz,
    offers: offerRepository,
    projects: projectRepositories.projects,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    terms: termsRepository,
    incomes: incomeRepository,
    purchases: purchaseRepository,
    payments,
    jobs,
    events,
    ids,
    clock,
    logger,
    webUrl,
  });
  const settleUps = new SettleUpService({
    unitOfWork,
    authz,
    settleUps: settleUpRepository,
    projects: projectRepositories.projects,
    memberships: projectRepositories.memberships,
    agreements: agreementRepository,
    assets: assetRepository,
    payments,
    events,
    ids,
    clock,
    logger,
    webUrl,
  });
  const stripeEventRepository = createStripeEventRepository(persistence);
  const stripeEvents = new StripeEventService({
    unitOfWork,
    stripeEvents: stripeEventRepository,
    webhooks: createPaymentWebhooks(config),
    payments,
    jobs,
    handlers:
      overrides.stripeEventHandlers ??
      stripeEventHandlers({
        ledger,
        payoutAccounts,
        pledges,
        collection,
        contributions,
        payouts,
        settleUps,
        offers,
      }),
    clock,
    logger,
  });
  // Privacy (#58): exports of one's own data, deleting one's account, and requests by email.
  const dataExportRepository = createDataExportRepository(persistence);
  const privacyRequestRepository = createPrivacyRequestRepository(persistence);
  const personalData = new PersonalData({
    users,
    memberships: projectRepositories.memberships,
    projects: projectRepositories.projects,
    roles: roleRepository,
    applications: applicationRepository,
    assets: assetRepository,
    chat: chatRepository,
    tasks: taskRepository,
    submissions: submissionRepository,
    settleUps: settleUpRepository,
    contributions: contributionRepository,
    transfers: payoutRepositories.transfers,
    credits: creditRepository,
    agentTokens: agentTokenRepository,
    securityEvents: securityEventRepository,
    notifications: notificationRepository,
    money,
  });
  const dataExports = new DataExportService({
    unitOfWork,
    exports: dataExportRepository,
    users,
    personalData,
    email,
    jobs,
    events,
    ids,
    clock,
    logger,
    webUrl,
  });
  const account = new AccountService({
    unitOfWork,
    users,
    userSync,
    chat,
    identity: identityProvider,
    jobs,
    logger,
  });
  const privacyRequests = new PrivacyRequestService({
    unitOfWork,
    requests: privacyRequestRepository,
    pledges: pledgeRepository,
    backers: pledges,
    campaigns: campaignRepository,
    projects: projectRepositories.projects,
    income: incomeRepository,
    invitations: invitationRepository,
    email,
    emailEnabled: config.email.mode !== 'disabled',
    ids,
    clock,
    logger,
    webUrl,
  });
  const maintenance = new MaintenanceService({
    clock,
    idempotencyStore,
    rateLimitStore,
    outbox,
    processed,
    emails,
    processedWebhooks,
    streamTickets,
    notifications: notificationRepository,
    agentTokens: agentTokenRepository,
    agentToolCalls: agentToolCallRepository,
    pageVisits,
    stripeEvents: stripeEventRepository,
    applications: applicationRepository,
    invitations: invitationRepository,
    pledges: pledgeRepository,
    dataExports: dataExportRepository,
    privacyRequests: privacyRequestRepository,
    logger,
  });

  // The relay runs where jobs run. It polls, and is woken early by Postgres notifications from
  // committed appends (or, in memory, by every append; it then waits for the unit to finish).
  // It hints the realtime hub, which the API processes listen to.
  const hub = createRealtimeHub(config, persistence, logger);
  const relay = new OutboxRelay({
    unitOfWork,
    outbox,
    processed,
    jobs,
    clock,
    logger,
    hub,
    subscriptions: consumers.map(subscriptionOf),
  });
  // What an operator needs (#59): status, alerts, the money check, and runs of failed work.
  const operator = new OperatorService({
    unitOfWork,
    outbox,
    jobs,
    stripeEvents: stripeEventRepository,
    payouts: payoutRepositories.payouts,
    transfers: payoutRepositories.transfers,
    pledges: pledgeRepository,
    costs: costRepository,
    settleUps: settleUpRepository,
    emails,
    suppressions,
    agentToolCalls: agentToolCallRepository,
    reconciliations: reconciliationRepository,
    payments,
    relay,
    email,
    telemetry,
    clock,
    logger,
    opsEmail: config.ops.email,
  });
  const relayLoop = new PollingLoop({
    name: 'outbox relay',
    run: () => relay.relayOnce(),
    idleMs: persistence.kind === 'postgres' ? 5_000 : 1_000,
    failureBackoffMs: 5_000,
    logger,
    errors,
  });
  let listener: PostgresListener | undefined;
  if (config.data.driver === 'postgres') {
    listener = new PostgresListener({
      url: config.data.directUrl.reveal(),
      channel: OUTBOX_CHANNEL,
      logger,
      onNotify: () => {
        relayLoop.wake();
      },
    });
  } else if (outbox instanceof MemoryOutboxRepository) {
    outbox.onAppend(() => {
      relayLoop.wake();
    });
  }
  // The relay stops first, since it enqueues jobs; then its listener; then the queue.
  closers.push(async () => {
    await listener?.stop();
  });
  closers.push(() => relayLoop.stop());

  const realtime = new RealtimeService({
    tickets: streamTickets,
    outbox,
    memberships: projectRepositories.memberships,
    authz,
    hub,
    clock,
    logger,
    heartbeatMs: overrides.realtimeHeartbeatMs,
  });
  // Before anything else closes, streams end as `shutdown`, so none reads a closing pool.
  closers.push(async () => {
    if (hub instanceof PostgresRealtimeHub) await hub.stop();
  });
  closers.push(() => {
    realtime.endAll();
    return Promise.resolve();
  });

  // Before the pools close, so no tool call is left reading one.
  const mcp = createMcpEndpoint(
    {
      agentCalls,
      agentReviews,
      agentTokens,
      agentWork,
      applicantNotes,
      applications,
      assets,
      briefs,
      campaigns,
      chat,
      checks: checkService,
      costs,
      kits,
      money,
      notes,
      notifications,
      offers,
      profiles,
      projectContext,
      settleUps,
      projects,
      roles,
      submissions,
      taskProposals,
      tasks,
    },
    {
      onError: (error) => {
        logger.warn({ err: error.message }, 'mcp request refused');
      },
    },
  );
  closers.push(() => mcp.close());

  const readiness = new ReadinessService(healthChecks, logger);
  const app = createApp({
    clock,
    ids,
    logger,
    telemetry,
    errors,
    idempotencyStore,
    rateLimitStore,
    readiness,
    email,
    identity,
    userSync,
    stripeEvents,
    profiles,
    projects,
    members,
    invitations,
    terms,
    agreements,
    lifecycle,
    pages,
    publicPages,
    roles,
    applications,
    applicantNotes,
    kits,
    submissions,
    reviews,
    checks: checkService,
    agentReviews,
    activity,
    tasks,
    taskProposals,
    notes,
    briefs,
    ledger,
    reconciliations,
    payoutAccounts,
    campaigns,
    pledges,
    collection,
    cancelRequests,
    costs,
    contributions,
    payouts,
    money,
    offers,
    settleUps,
    credits,
    securityEvents,
    dataExports,
    privacyRequests,
    account,
    ops,
    chat,
    reads,
    realtime,
    assets,
    notifications,
    agentTokens,
    agentActivity,
    claudeCode: new ClaudeCodeService({
      agentTokens,
      board: tasks,
      apiUrl: config.http.publicApiUrl,
    }),
    mcp,
    localFiles: files.localFiles,
    settings: httpSettings(config),
  });

  let started: Promise<void> | undefined;
  let closed: Promise<void> | undefined;
  return {
    config,
    role,
    clock,
    ids,
    logger,
    telemetry,
    errors,
    unitOfWork,
    readiness,
    jobs,
    events,
    email,
    identity,
    userSync,
    stripeEvents,
    realtime,
    operator,
    app,
    start() {
      started ??= (async () => {
        await jobs.start();
        // The API serves streams, so it hears hints; the worker only sends them.
        if (role === 'api' && hub instanceof PostgresRealtimeHub) await hub.start();
        if (!runsJobs(config, role)) return;
        await registerJobs(jobs, jobList, {
          maintenance,
          events: consumption,
          email,
          memberships: members,
          invitations,
          activity,
          assets,
          notifications,
          agentTokens,
          briefs,
          kits,
          stripeEvents,
          ledger,
          reconciliations,
          payoutAccounts,
          pledges,
          collection,
          cancelRequests,
          contributions,
          costReleases,
          payouts,
          offers,
          settleUps,
          credits,
          securityEvents,
          applications,
          dataExports,
          account,
          operator,
        });
        await listener?.start();
        relayLoop.start();
      })();
      return started;
    },
    close() {
      closed ??= (async () => {
        for (const close of closers.reverse()) await close();
      })();
      return closed;
    },
  };
}

/**
 * Loads the configuration for an entry point. On problems it prints the list (names and reasons,
 * never values) to stderr and exits with status 1.
 */
export function loadConfigOrExit(env: NodeJS.ProcessEnv = process.env): Config {
  try {
    return loadConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
