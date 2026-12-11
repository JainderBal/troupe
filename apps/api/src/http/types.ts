import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdempotencyStore } from '../ports/idempotency.js';
import type { IdGenerator } from '../ports/ids.js';
import type { ErrorReporter } from '../ports/error-reporter.js';
import type { Logger } from '../ports/logger.js';
import type { Telemetry } from '../ports/telemetry.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import type { LocalObjectEndpoints } from '../ports/storage.js';
import type { ActivityService } from '../services/activity.js';
import type { AgentActivityService } from '../services/agent-activity.js';
import type { AgentCaller } from '../services/agent-calls.js';
import type { AgentTokenService } from '../services/agent-tokens.js';
import type { ClaudeCodeService } from '../services/claude-code.js';
import type { ApplicantNoteService } from '../services/applicant-notes.js';
import type { KitService } from '../services/kits.js';
import type { ApplicationService } from '../services/applications.js';
import type { AssetService } from '../services/assets.js';
import type { ChatService } from '../services/chat.js';
import type { OpsService } from '../services/ops.js';
import type { ReadService } from '../services/reads.js';
import type { RealtimeService } from '../services/realtime.js';
import type { BriefService } from '../services/briefs.js';
import type { LedgerService } from '../services/ledger.js';
import type { ReconciliationService } from '../services/reconciliations.js';
import type { PayoutAccountService } from '../services/payout-accounts.js';
import type { CampaignService } from '../services/campaigns.js';
import type { CancelRequestService } from '../services/cancel-requests.js';
import type { ContributionService } from '../services/contributions.js';
import type { MoneyService } from '../services/money.js';
import type { OfferService } from '../services/offers.js';
import type { SettleUpService } from '../services/settle-ups.js';
import type { CreditService } from '../services/credits.js';
import type { SecurityEventService } from '../services/security-events.js';
import type { AccountService } from '../services/account.js';
import type { DataExportService } from '../services/data-exports.js';
import type { PrivacyRequestService } from '../services/privacy-requests.js';
import type { PayoutService } from '../services/payouts.js';
import type { CostService } from '../services/costs.js';
import type { CollectionService } from '../services/collection.js';
import type { PledgeService } from '../services/pledges.js';
import type { NoteService } from '../services/notes.js';
import type { ReviewService } from '../services/reviews.js';
import type { CheckService } from '../services/checks.js';
import type { AgentReviewService } from '../services/agent-reviews.js';
import type { SubmissionService } from '../services/submissions.js';
import type { TaskProposalService } from '../services/task-proposals.js';
import type { TaskService } from '../services/tasks.js';
import type { EmailService } from '../services/email/email-service.js';
import type { IdentityService, SignInRefusal } from '../services/identity.js';
import type { InvitationService } from '../services/invitations.js';
import type { MembershipService } from '../services/memberships.js';
import type { NotificationService } from '../services/notifications.js';
import type { TermsService } from '../services/terms.js';
import type { AgreementService } from '../services/agreements.js';
import type { LifecycleService } from '../services/lifecycle.js';
import type { ProjectPageService } from '../services/project-pages.js';
import type { PublicPageService } from '../services/public-pages.js';
import type { RoleService } from '../services/roles.js';
import type { ProfileService } from '../services/profiles.js';
import type { ProjectService } from '../services/projects.js';
import type { StripeEventService } from '../services/stripe-events.js';
import type { UserSyncService } from '../services/user-sync.js';
import type { ReadinessService } from '../services/readiness.js';

/** Values every request handler can read from the Hono context. */
export interface AppVariables {
  requestId: string;
  logger: Logger;
  /** The signed-in user and how they reached Troupe, set by `authenticate`. */
  actor?: Actor;
  /** The signed-in user's id, for keys and logs (the same as `actor.userId`). */
  userId?: string;
  /** The agent token a call to `/mcp` came with (#26), for its rate limit and logs. */
  agentTokenId?: string;
  /** Why a request that carried credentials is not signed in. */
  signInRefusal?: SignInRefusal;
  /** The identity provider could not be asked; routes that need a user fail with it. */
  authenticationError?: Error;
}

export interface AppEnv {
  Variables: AppVariables;
}

/**
 * How people sign in (#155): with development sign-in, where browsers may send the `X-Dev-User`
 * header (never in production), or with Clerk, whose publishable key the web app needs.
 */
export type SignIn =
  { readonly mode: 'dev' } | { readonly mode: 'clerk'; readonly publishableKey: string };

export interface HttpSettings {
  /** Serve the development-only routes (`/api/dev/*`). Never in production. */
  readonly devRoutes: boolean;
  /** How people sign in, which `GET /api/v1/meta` tells the web app. */
  readonly signIn: SignIn;
  /** Browser origins allowed to call the API (CORS), for example the web app's URL. */
  readonly webOrigins: readonly string[];
  /** Largest accepted request body, in bytes. */
  readonly bodyLimitBytes: number;
  /** How long a request may run before it is answered with a 504 (#57); see `requestTimeout`. */
  readonly requestTimeoutMs: number;
  /**
   * How many proxies in front of the API append to `X-Forwarded-For` (0: the header is ignored).
   * The client address is that many entries from the right; see `clientAddress`.
   */
  readonly trustedProxies: number;
  /** Default limit per client address across `/api`. */
  readonly rateLimit: { readonly limit: number; readonly windowMs: number };
  /** Limit per signed-in user on creator search and handle lookups, so handles cannot be walked. */
  readonly lookupRateLimit: { readonly limit: number; readonly windowMs: number };
  /** Limit per agent token on `/mcp` (#27), so one busy agent cannot crowd out the rest. */
  readonly agentRateLimit: { readonly limit: number; readonly windowMs: number };
  /** Limit per client address on the public project page (#92), which anyone can open. */
  readonly pageRateLimit: { readonly limit: number; readonly windowMs: number };
  /** Limit per client address on opening pledges (#97), each a customer and Checkout in Stripe. */
  readonly pledgeRateLimit: { readonly limit: number; readonly windowMs: number };
  /** Limit per client address on buying an offer (#38), each a Checkout in Stripe. */
  readonly purchaseRateLimit: { readonly limit: number; readonly windowMs: number };
  /** Limit per signed-in user on asking for an export of their data (#58), each a heavy job. */
  readonly exportRateLimit: { readonly limit: number; readonly windowMs: number };
  /**
   * Limit per client address on privacy requests by email and their confirmations (#58): each
   * request emails someone.
   */
  readonly privacyRateLimit: { readonly limit: number; readonly windowMs: number };
  /** `Idempotency-Key`: how long responses are replayed, and how long a running request holds its key. */
  readonly idempotency: { readonly ttlMs: number; readonly leaseMs: number };
}

/** The MCP endpoint (#27): served at `/mcp` for a caller whose agent token was let in. */
export interface McpEndpoint {
  handle(request: Request, caller: AgentCaller): Promise<Response>;
}

/** Everything the HTTP layer needs, provided by the composition root. */
export interface HttpDeps {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Traces every request and times it (#59). */
  readonly telemetry: Telemetry;
  /** Where an unexpected error is reported (#59). */
  readonly errors: ErrorReporter;
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
  readonly readiness: ReadinessService;
  readonly email: EmailService;
  readonly identity: IdentityService;
  readonly userSync: UserSyncService;
  readonly stripeEvents: StripeEventService;
  readonly profiles: ProfileService;
  readonly projects: ProjectService;
  readonly members: MembershipService;
  readonly invitations: InvitationService;
  readonly terms: TermsService;
  readonly agreements: AgreementService;
  readonly lifecycle: LifecycleService;
  /** The unlisted project page (#90), for its owners. */
  readonly pages: ProjectPageService;
  /** The same page, for anyone with its link (#92). */
  readonly publicPages: PublicPageService;
  /** Open roles (#91). */
  readonly roles: RoleService;
  /** Applying for them through a page's link, and the owners' decisions (#93). */
  readonly applications: ApplicationService;
  /** The owners' notes on applications (#96). */
  readonly applicantNotes: ApplicantNoteService;
  /** Each member's pitch and release kit (#52). */
  readonly kits: KitService;
  /** Members' deliveries, and how they are approved (#33). */
  readonly submissions: SubmissionService;
  /** Owners' reviews of deliveries, and what they deliver (#34). */
  readonly reviews: ReviewService;
  readonly checks: CheckService;
  readonly agentReviews: AgentReviewService;
  readonly activity: ActivityService;
  readonly tasks: TaskService;
  readonly taskProposals: TaskProposalService;
  readonly notes: NoteService;
  readonly briefs: BriefService;
  readonly ledger: LedgerService;
  readonly reconciliations: ReconciliationService;
  readonly payoutAccounts: PayoutAccountService;
  /** The project's all-or-nothing campaign (#97), for the people in it. */
  readonly campaigns: CampaignService;
  readonly cancelRequests: CancelRequestService;
  /** Shared costs (#42), proposed for tasks and approved by everyone. */
  readonly costs: CostService;
  /** Each member's share of an approved cost (#43), which they pay through Checkout. */
  readonly contributions: ContributionService;
  /** Payouts of what a done project holds (#40), approved by everyone by hand. */
  readonly payouts: PayoutService;
  /** The money page (#41): worked out from the ledger, payouts and costs, never stored. */
  readonly money: MoneyService;
  /** What a project sells from its page (#38, #144), and buying it there. */
  readonly offers: OfferService;
  /** What receivers of settled-up sources declare and pay in (#100). */
  readonly settleUps: SettleUpService;
  readonly credits: CreditService;
  readonly securityEvents: SecurityEventService;
  readonly dataExports: DataExportService;
  readonly privacyRequests: PrivacyRequestService;
  readonly account: AccountService;
  /** Backers' pledges, through a page's link, and their own link to them. */
  readonly pledges: PledgeService;
  readonly collection: CollectionService;
  readonly ops: OpsService;
  readonly chat: ChatService;
  readonly reads: ReadService;
  readonly realtime: RealtimeService;
  readonly assets: AssetService;
  readonly notifications: NotificationService;
  readonly agentTokens: AgentTokenService;
  readonly agentActivity: AgentActivityService;
  readonly claudeCode: ClaudeCodeService;
  readonly mcp: McpEndpoint;
  /** The local storage driver's upload and download URLs; null when files are in a bucket. */
  readonly localFiles: LocalObjectEndpoints | null;
  readonly settings: HttpSettings;
}
