import { OpenAPIHono } from '@hono/zod-openapi';
import { Scalar } from '@scalar/hono-api-reference';
import { bodyLimit } from 'hono/body-limit';
import { except } from 'hono/combine';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import {
  errorHandler,
  fieldErrorsFromZod,
  invalidRequest,
  notFoundHandler,
  payloadTooLarge,
} from './errors.js';
import { DEV_USER_HEADER } from '../ports/identity.js';
import { authenticate, requireSignIn } from './middleware/authentication.js';
import { IDEMPOTENCY_KEY_HEADER, idempotency, REPLAYED_HEADER } from './middleware/idempotency.js';
import { callerKey, clientAddress, rateLimit } from './middleware/rate-limit.js';
import { requestTimeout, staysOpen } from './middleware/request-timeout.js';
import { requestContext } from './middleware/request-context.js';
import {
  BEARER_AUTH,
  bearerAuthScheme,
  DOCS_PATH,
  OPENAPI_PATH,
  openApiConfig,
} from './openapi.js';
import { registerCreatorRoutes } from './routes/creators.js';
import { registerCreditRoutes } from './routes/credits.js';
import { registerPrivacyRoutes } from './routes/privacy.js';
import { registerSecurityEventRoutes } from './routes/security-events.js';
import { registerDevMailboxRoutes } from './routes/dev-mailbox.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerMeRoutes } from './routes/me.js';
import { registerInvitationRoutes } from './routes/invitations.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerReadRoutes } from './routes/reads.js';
import { registerRealtimeRoutes } from './routes/realtime.js';
import { registerReviewRoutes } from './routes/reviews.js';
import { registerCheckRoutes } from './routes/checks.js';
import { registerSubmissionRoutes } from './routes/submissions.js';
import { registerTermsRoutes } from './routes/terms.js';
import { registerMetaRoutes } from './routes/meta.js';
import { registerProjectPageRoutes } from './routes/project-pages.js';
import { registerPublicPageRoutes } from './routes/public-pages.js';
import { registerOfferRoutes } from './routes/offers.js';
import { registerPledgeRoutes } from './routes/pledges.js';
import { registerLifecycleRoutes, registerProjectRoutes } from './routes/projects.js';
import { registerRoleRoutes } from './routes/roles.js';
import { registerActivityRoutes } from './routes/activity.js';
import { registerApplicantNoteRoutes } from './routes/applicant-notes.js';
import { registerKitRoutes } from './routes/kits.js';
import { registerApplicationRoutes } from './routes/applications.js';
import { registerAgentTokenRoutes } from './routes/agent-tokens.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerClaudeCodeRoutes } from './routes/claude-code.js';
import { registerMcpRoute } from './routes/mcp.js';
import { registerNoteRoutes } from './routes/notes.js';
import { registerBriefRoutes } from './routes/briefs.js';
import { registerMoneyRoutes } from './routes/money.js';
import { registerSettleUpRoutes } from './routes/settle-ups.js';
import { registerPayoutAccountRoutes } from './routes/payout-accounts.js';
import { registerCampaignRoutes } from './routes/campaigns.js';
import { registerCancelRequestRoutes } from './routes/cancel-requests.js';
import { registerContributionRoutes } from './routes/contributions.js';
import { registerPayoutRoutes } from './routes/payouts.js';
import { registerCostRoutes } from './routes/costs.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerTaskProposalRoutes } from './routes/task-proposals.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { registerAgreementRoutes } from './routes/agreements.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { tracing } from './middleware/tracing.js';
import { ProblemSchema } from './schemas.js';
import type { AppEnv, HttpDeps } from './types.js';

/** A year: how long browsers keep to HTTPS for the API (#57). */
export const HSTS_MAX_AGE_SECONDS = 31_536_000;

/** Nothing an answer holds may run, load anything or be framed (#57). */
export const API_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'; sandbox";

/**
 * Builds the Hono application: middleware, routes, OpenAPI document and error mapping. It has no
 * side effects (no listening socket), so tests call `app.request()` directly.
 */
export function createApp(deps: HttpDeps): OpenAPIHono<AppEnv> {
  const { settings } = deps;
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return invalidRequest(c, fieldErrorsFromZod(result.error, result.target));
      }
      return undefined;
    },
  });

  // First, so the request's span is current in everything after it, its log line included (#59).
  app.use('*', tracing(deps.telemetry));
  app.use('*', requestContext(deps));
  app.use(
    '*',
    secureHeaders({
      // API responses are read cross-origin by the web app; CORS decides who may read them.
      crossOriginResourcePolicy: 'cross-origin',
      xFrameOptions: 'DENY',
      // A year, as ASVS asks (#57); the default is half that.
      strictTransportSecurity: `max-age=${HSTS_MAX_AGE_SECONDS}; includeSubDomains`,
    }),
  );
  // Answers are JSON, and files to save: none is a page, so nothing in one may run, load or be
  // framed (#57). The API's reference is the one page, and loads its viewer.
  app.use(
    '*',
    except(
      (c) => c.req.path === DOCS_PATH,
      async (c, next) => {
        await next();
        c.res.headers.set('Content-Security-Policy', API_CONTENT_SECURITY_POLICY);
      },
    ),
  );
  app.use(
    '/api/*',
    cors({
      origin: (origin) => (settings.webOrigins.includes(origin) ? origin : null),
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Authorization',
        'Content-Type',
        'If-Match',
        IDEMPOTENCY_KEY_HEADER,
        // Sent by `EventSource` when it reconnects to a realtime stream by itself.
        'Last-Event-ID',
        'X-Request-Id',
        ...(settings.signIn.mode === 'dev' ? [DEV_USER_HEADER] : []),
      ],
      exposeHeaders: [
        'ETag',
        REPLAYED_HEADER,
        'Retry-After',
        'X-Request-Id',
        'RateLimit-Limit',
        'RateLimit-Remaining',
        'RateLimit-Reset',
        'WWW-Authenticate',
      ],
      maxAge: 600,
    }),
  );
  // A request that stays open by design is never cut off; any other is answered in time (#57).
  app.use(
    '/api/*',
    except((c) => staysOpen(c.req.method, c.req.path), requestTimeout(settings.requestTimeoutMs)),
  );
  // A file sent to one of the local storage driver's upload URLs is as large as the URL was
  // signed for, which the store holds it to, byte for byte.
  app.use(
    '/api/*',
    except(
      (c) => c.req.method === 'PUT' && c.req.path.startsWith('/api/v1/uploads/'),
      bodyLimit({
        maxSize: settings.bodyLimitBytes,
        onError: (c) => payloadTooLarge(c, settings.bodyLimitBytes),
      }),
    ),
  );
  app.use(
    '/api/*',
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'global',
      limit: settings.rateLimit.limit,
      windowMs: settings.rateLimit.windowMs,
      key: (c) =>
        c.req.method === 'OPTIONS' ? null : `ip:${clientAddress(c, settings.trustedProxies)}`,
    }),
  );
  // After the address limit, so a flood of forged tokens is cut off before it costs a check.
  app.use('/api/*', authenticate(deps.identity));
  // Before idempotency, so a request that is refused never claims a key.
  app.use('/api/v1/*', requireSignIn());
  // Keys belong to the signed-in user (or to the address, signed out).
  app.use(
    '/api/*',
    idempotency(deps.idempotencyStore, deps.clock, deps.ids, {
      ...settings.idempotency,
      scope: (c) => callerKey(c, settings.trustedProxies),
    }),
  );

  // Creators' own Claude Code (#27): an agent token, never a session or a browser.
  registerMcpRoute(app, deps);

  app.openAPIRegistry.register('Problem', ProblemSchema);
  app.openAPIRegistry.registerComponent('securitySchemes', BEARER_AUTH, bearerAuthScheme);
  registerHealthRoutes(app, deps.readiness);
  registerMetaRoutes(app, settings.signIn);
  registerMeRoutes(app, deps.profiles);
  // Profiles and what they show count against one per-user limit, so nobody walks every handle.
  const lookupLimit = rateLimit(deps.rateLimitStore, deps.clock, {
    name: 'lookup',
    limit: settings.lookupRateLimit.limit,
    windowMs: settings.lookupRateLimit.windowMs,
    key: (c) => callerKey(c, settings.trustedProxies),
  });
  registerCreatorRoutes(app, deps.profiles, lookupLimit);
  registerCreditRoutes(app, deps.credits, lookupLimit);
  registerProjectRoutes(app, deps.projects);
  registerMemberRoutes(app, deps.members);
  registerInvitationRoutes(app, deps.invitations);
  registerTermsRoutes(app, deps.terms);
  registerLifecycleRoutes(app, deps.lifecycle);
  registerProjectPageRoutes(app, deps.pages);
  // One count per address for everything on a page's link: viewing it, and applying through it.
  const pageLimit = rateLimit(deps.rateLimitStore, deps.clock, {
    name: 'page',
    limit: settings.pageRateLimit.limit,
    windowMs: settings.pageRateLimit.windowMs,
    key: (c) => `ip:${clientAddress(c, settings.trustedProxies)}`,
  });
  registerPublicPageRoutes(app, deps.publicPages, pageLimit, settings.trustedProxies);
  registerPledgeRoutes(
    app,
    deps.pledges,
    deps.collection,
    pageLimit,
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'pledge',
      limit: settings.pledgeRateLimit.limit,
      windowMs: settings.pledgeRateLimit.windowMs,
      key: (c) => `ip:${clientAddress(c, settings.trustedProxies)}`,
    }),
  );
  registerOfferRoutes(
    app,
    deps.offers,
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'purchase',
      limit: settings.purchaseRateLimit.limit,
      windowMs: settings.purchaseRateLimit.windowMs,
      key: (c) => `ip:${clientAddress(c, settings.trustedProxies)}`,
    }),
  );
  registerRoleRoutes(app, deps.roles);
  registerApplicationRoutes(app, deps.applications, pageLimit);
  registerApplicantNoteRoutes(app, deps.applicantNotes);
  registerKitRoutes(app, deps.kits);
  registerSubmissionRoutes(app, deps.submissions);
  registerReviewRoutes(app, deps.reviews);
  registerCheckRoutes(app, deps.checks, deps.agentReviews);
  registerAgreementRoutes(app, deps.agreements);
  registerActivityRoutes(app, deps.activity);
  registerTaskRoutes(app, deps.tasks);
  registerTaskProposalRoutes(app, deps.taskProposals);
  registerNoteRoutes(app, deps.notes);
  registerBriefRoutes(app, deps.briefs);
  registerMoneyRoutes(app, deps.ledger, deps.reconciliations, deps.money);
  registerSettleUpRoutes(app, deps.settleUps);
  registerPayoutAccountRoutes(app, deps.payoutAccounts);
  registerCampaignRoutes(app, deps.campaigns);
  registerCancelRequestRoutes(app, deps.cancelRequests);
  registerCostRoutes(app, deps.costs);
  registerContributionRoutes(app, deps.contributions);
  registerPayoutRoutes(app, deps.payouts);
  registerOpsRoutes(app, deps.ops);
  registerChatRoutes(app, deps.chat);
  registerReadRoutes(app, deps.reads);
  registerRealtimeRoutes(app, deps.realtime);
  registerAssetRoutes(app, deps.assets, deps.localFiles);
  registerNotificationRoutes(app, deps.notifications);
  registerAgentTokenRoutes(app, deps.agentTokens);
  registerSecurityEventRoutes(app, deps.securityEvents);
  registerPrivacyRoutes(
    app,
    deps,
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'export',
      limit: settings.exportRateLimit.limit,
      windowMs: settings.exportRateLimit.windowMs,
      key: (c) => callerKey(c, settings.trustedProxies),
    }),
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'privacy',
      limit: settings.privacyRateLimit.limit,
      windowMs: settings.privacyRateLimit.windowMs,
      key: (c) => `ip:${clientAddress(c, settings.trustedProxies)}`,
    }),
  );
  registerClaudeCodeRoutes(app, deps);
  registerWebhookRoutes(app, deps.userSync, deps.stripeEvents);
  if (settings.devRoutes) registerDevMailboxRoutes(app, deps.email);

  app.doc31(OPENAPI_PATH, openApiConfig);
  app.get(DOCS_PATH, Scalar({ url: OPENAPI_PATH, pageTitle: 'Troupe API' }));

  app.notFound(notFoundHandler());
  app.onError(errorHandler(deps.logger, deps.errors));
  return app;
}
