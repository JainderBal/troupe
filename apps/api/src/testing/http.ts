import type { OpenAPIHono } from '@hono/zod-openapi';
import { createApp } from '../http/app.js';
import type { AppEnv, HttpDeps, HttpSettings } from '../http/types.js';
import { MemoryIdempotencyStore } from '../infra/memory-idempotency-store.js';
import { MemoryRateLimitStore } from '../infra/memory-rate-limit-store.js';
import { createMcpEndpoint } from '../mcp/server.js';
import { NO_ERROR_REPORTER, type ErrorReporter } from '../ports/error-reporter.js';
import type { IdempotencyStore } from '../ports/idempotency.js';
import type { LocalObjectEndpoints } from '../ports/storage.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import { NO_TELEMETRY, type Telemetry } from '../ports/telemetry.js';
import type { EmailService } from '../services/email/email-service.js';
import { ReadinessService } from '../services/readiness.js';
import { FixedClock } from './fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity } from './identity.js';
import { MemoryLogger } from './memory-logger.js';
import {
  createMemoryProjects,
  type MemoryProjects,
  type MemoryProjectsOptions,
} from './projects.js';
import { SequentialIds } from './sequential-ids.js';
import { createMemoryStripeEvents, type MemoryStripeEvents } from './stripe.js';
import { TEST_WEB_ORIGIN } from './web-origin.js';

export { TEST_WEB_ORIGIN };

export function testHttpSettings(overrides: Partial<HttpSettings> = {}): HttpSettings {
  return {
    devRoutes: true,
    signIn: { mode: 'dev' },
    webOrigins: [TEST_WEB_ORIGIN],
    bodyLimitBytes: 1024,
    requestTimeoutMs: 10_000,
    trustedProxies: 1,
    rateLimit: { limit: 100, windowMs: 60_000 },
    lookupRateLimit: { limit: 60, windowMs: 60_000 },
    pageRateLimit: { limit: 60, windowMs: 60_000 },
    pledgeRateLimit: { limit: 10, windowMs: 60 * 60_000 },
    exportRateLimit: { limit: 3, windowMs: 24 * 60 * 60_000 },
    privacyRateLimit: { limit: 5, windowMs: 60 * 60_000 },
    purchaseRateLimit: { limit: 20, windowMs: 60 * 60_000 },
    agentRateLimit: { limit: 120, windowMs: 60_000 },
    idempotency: { ttlMs: 24 * 60 * 60_000, leaseMs: 60_000 },
    ...overrides,
  };
}

export interface TestAppOptions {
  /** Traces requests (#59); none by default. */
  readonly telemetry?: Telemetry;
  /** Where unexpected errors go (#59); nowhere by default. */
  readonly errors?: ErrorReporter;
  readonly idempotencyStore?: IdempotencyStore;
  readonly rateLimitStore?: RateLimitStore;
  readonly readiness?: ReadinessService;
  readonly email?: EmailService;
  /**
   * Sign-in, webhook sync and profiles over one memory store (`createMemoryIdentity`). Default:
   * development sign-in (`signedInAs`), refusing every webhook.
   */
  readonly identity?: MemoryIdentity;
  readonly settings?: Partial<HttpSettings>;
  /**
   * The local storage driver's routes. Default: the projects' memory store, whose signed URLs are
   * on the app; null, as with a bucket, to turn them off.
   */
  readonly localFiles?: LocalObjectEndpoints | null;
  /** What the deployment leaves out, such as email or file storage (#32). */
  readonly projects?: MemoryProjectsOptions;
  /**
   * Stripe's events (#36). Default: over the identity's store, with the test secrets and no
   * handlers.
   */
  readonly stripe?: MemoryStripeEvents;
}

export interface TestApp {
  readonly app: OpenAPIHono<AppEnv>;
  readonly clock: FixedClock;
  readonly logger: MemoryLogger;
  /** The app's users and their records, for tests to look into. */
  readonly identity: MemoryIdentity;
  /** The app's projects, for tests to set up what the API cannot do yet. */
  readonly projects: MemoryProjects;
  /** The app's Stripe events and their jobs. */
  readonly stripe: MemoryStripeEvents;
}

/**
 * The real HTTP app (every middleware, the error mapping, the OpenAPI document) with memory
 * adapters, a fixed clock and sequential ids. Tests add their own routes to it.
 */
export function createTestApp(options: TestAppOptions = {}): TestApp {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const logger = new MemoryLogger();
  const ids = new SequentialIds();
  const memoryIdentity = options.identity ?? createMemoryIdentity({ clock, ids, logger });
  const memoryProjects = createMemoryProjects(
    memoryIdentity,
    { clock, ids, logger },
    options.projects,
  );
  const stripe =
    options.stripe ??
    createMemoryStripeEvents({
      clock,
      ids,
      logger,
      store: memoryIdentity.store,
      unitOfWork: memoryIdentity.unitOfWork,
    });
  const deps: HttpDeps = {
    clock,
    ids,
    logger,
    telemetry: options.telemetry ?? NO_TELEMETRY,
    errors: options.errors ?? NO_ERROR_REPORTER,
    idempotencyStore: options.idempotencyStore ?? new MemoryIdempotencyStore(),
    rateLimitStore: options.rateLimitStore ?? new MemoryRateLimitStore(),
    readiness: options.readiness ?? new ReadinessService([], logger),
    email: options.email ?? memoryProjects.mail.email,
    identity: memoryIdentity.identity,
    userSync: memoryIdentity.userSync,
    stripeEvents: stripe.service,
    profiles: memoryIdentity.profiles,
    projects: memoryProjects.projects,
    members: memoryProjects.members,
    invitations: memoryProjects.invitations,
    terms: memoryProjects.terms,
    agreements: memoryProjects.agreements,
    lifecycle: memoryProjects.lifecycle,
    pages: memoryProjects.pages,
    publicPages: memoryProjects.publicPages,
    roles: memoryProjects.roles,
    applications: memoryProjects.applications,
    applicantNotes: memoryProjects.applicantNotes,
    kits: memoryProjects.kits,
    submissions: memoryProjects.submissions,
    reviews: memoryProjects.reviews,
    checks: memoryProjects.checks,
    agentReviews: memoryProjects.agentReviews,
    activity: memoryProjects.activity,
    tasks: memoryProjects.tasks,
    taskProposals: memoryProjects.taskProposals,
    notes: memoryProjects.notes,
    briefs: memoryProjects.briefs,
    ledger: memoryProjects.ledger,
    reconciliations: memoryProjects.reconciliations,
    payoutAccounts: memoryProjects.payoutAccounts,
    campaigns: memoryProjects.campaigns,
    pledges: memoryProjects.pledges,
    contributions: memoryProjects.contributions,
    payouts: memoryProjects.payouts,
    money: memoryProjects.money,
    offers: memoryProjects.offers,
    settleUps: memoryProjects.settleUps,
    credits: memoryProjects.credits,
    securityEvents: memoryProjects.securityEvents,
    dataExports: memoryProjects.dataExports,
    privacyRequests: memoryProjects.privacyRequests,
    account: memoryProjects.account,
    collection: memoryProjects.collection,
    cancelRequests: memoryProjects.cancelRequests,
    costs: memoryProjects.costs,
    ops: memoryProjects.ops,
    chat: memoryProjects.chat,
    reads: memoryProjects.reads,
    realtime: memoryProjects.realtime,
    assets: memoryProjects.assets,
    notifications: memoryProjects.notifications,
    agentTokens: memoryProjects.agentTokens,
    agentActivity: memoryProjects.agentActivity,
    claudeCode: memoryProjects.claudeCode,
    mcp: createMcpEndpoint(
      {
        agentCalls: memoryProjects.agentCalls,
        agentReviews: memoryProjects.agentReviews,
        agentTokens: memoryProjects.agentTokens,
        agentWork: memoryProjects.agentWork,
        applicantNotes: memoryProjects.applicantNotes,
        applications: memoryProjects.applications,
        assets: memoryProjects.assets,
        briefs: memoryProjects.briefs,
        campaigns: memoryProjects.campaigns,
        chat: memoryProjects.chat,
        checks: memoryProjects.checks,
        costs: memoryProjects.costs,
        kits: memoryProjects.kits,
        money: memoryProjects.money,
        offers: memoryProjects.offers,
        settleUps: memoryProjects.settleUps,
        notes: memoryProjects.notes,
        notifications: memoryProjects.notifications,
        profiles: memoryIdentity.profiles,
        projectContext: memoryProjects.projectContext,
        projects: memoryProjects.projects,
        roles: memoryProjects.roles,
        submissions: memoryProjects.submissions,
        taskProposals: memoryProjects.taskProposals,
        tasks: memoryProjects.tasks,
      },
      {
        onError: (error) => {
          logger.warn({ err: error.message }, 'mcp request refused');
        },
      },
    ),
    localFiles: options.localFiles === undefined ? memoryProjects.storage : options.localFiles,
    settings: testHttpSettings(options.settings),
  };
  return {
    app: createApp(deps),
    clock,
    logger,
    identity: memoryIdentity,
    projects: memoryProjects,
    stripe,
  };
}
