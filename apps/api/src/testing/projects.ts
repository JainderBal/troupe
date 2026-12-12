import { randomBytes } from 'node:crypto';
import type { NumberedEvent } from '../domain/events.js';
import type { Membership, Role } from '../domain/projects.js';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import { recordFeeJob } from '../jobs/ledger.js';
import { chargePledgeJob, refundPledgeJob } from '../jobs/collection.js';
import { releasePledgeCardJob } from '../jobs/pledges.js';
import {
  MemoryIncomeRepository,
  MemoryLedgerRepository,
  MemoryReconciliationRepository,
} from '../repositories/memory/ledger.js';
import { MemoryPayoutAccountRepository } from '../repositories/memory/payout-accounts.js';
import { MemoryCampaignRepository } from '../repositories/memory/campaigns.js';
import { MemoryOfferRepository } from '../repositories/memory/offers.js';
import { MemoryPurchaseRepository } from '../repositories/memory/purchases.js';
import { MemorySettleUpRepository } from '../repositories/memory/settle-ups.js';
import { MemoryCreditRepository } from '../repositories/memory/credits.js';
import { MemorySecurityEventRepository } from '../repositories/memory/security-events.js';
import { MemoryPledgeRepository } from '../repositories/memory/pledges.js';
import { CampaignService } from '../services/campaigns.js';
import {
  MemoryCancelRequestRepository,
  MemoryShipByWarningRepository,
} from '../repositories/memory/cancel-requests.js';
import { CancelRequestLapser } from '../services/cancel-request-lapser.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
} from '../jobs/contributions.js';
import { refundContributionJob, releaseCostJob } from '../jobs/costs.js';
import { MemoryContributionRepository } from '../repositories/memory/contributions.js';
import { MemoryCostChangeRepository } from '../repositories/memory/cost-changes.js';
import { ContributionCanceller, ContributionService } from '../services/contributions.js';
import { CostHistory } from '../services/cost-history.js';
import { CostLapser } from '../services/cost-lapser.js';
import { CostReleaseService } from '../services/cost-releases.js';
import { reverseTransferJob, sendPayoutJob } from '../jobs/payouts.js';
import { refundSalesJob, syncOfferJob } from '../jobs/offers.js';
import { buildDataExportJob, deleteIdentityJob } from '../jobs/privacy.js';
import {
  MemoryPayoutRepository,
  MemoryPayoutUnwindRepository,
  MemoryTransferRepository,
} from '../repositories/memory/payouts.js';
import { MoneyService } from '../services/money.js';
import { OfferService } from '../services/offers.js';
import { SettleUpService } from '../services/settle-ups.js';
import { CreditGranter } from '../services/credit-granter.js';
import { CreditService } from '../services/credits.js';
import { SecurityEventService } from '../services/security-events.js';
import { PayoutService } from '../services/payouts.js';
import { CostService } from '../services/costs.js';
import { DEFAULT_COST_MAX_CENTS } from '../domain/costs.js';
import { MemoryCostRepository } from '../repositories/memory/costs.js';
import { CancelRequestService } from '../services/cancel-requests.js';
import { CollectionService } from '../services/collection.js';
import { PledgeService } from '../services/pledges.js';
import { LedgerService } from '../services/ledger.js';
import { ReconciliationService } from '../services/reconciliations.js';
import { PayoutAccountService } from '../services/payout-accounts.js';
import { FakePayments } from './payments.js';
import { MemoryRateLimitStore } from '../infra/memory-rate-limit-store.js';
import { MemoryRealtimeHub } from '../infra/memory-realtime-hub.js';
import { writeBriefJob } from '../jobs/briefs.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { ObjectStorage } from '../ports/storage.js';
import { MemoryActivityRepository } from '../repositories/memory/activity.js';
import { MemoryAgentTokenRepository } from '../repositories/memory/agent-tokens.js';
import { MemoryAgentToolCallRepository } from '../repositories/memory/agent-tool-calls.js';
import { MemoryAgentSessionRepository } from '../repositories/memory/agent-sessions.js';
import { MemoryAgreementRepository } from '../repositories/memory/agreements.js';
import { MemoryAssetRepository } from '../repositories/memory/assets.js';
import { MemoryBriefRepository } from '../repositories/memory/briefs.js';
import { MemoryRoleRepository } from '../repositories/memory/roles.js';
import { MemoryApplicantNoteRepository } from '../repositories/memory/applicant-notes.js';
import { MemoryKitRepository } from '../repositories/memory/kits.js';
import { MemorySubmissionRepository } from '../repositories/memory/submissions.js';
import { MemoryAgentReviewRepository } from '../repositories/memory/agent-reviews.js';
import { MemoryApplicationRepository } from '../repositories/memory/applications.js';
import { MemoryPageVisitRepository } from '../repositories/memory/page-visits.js';
import { MemoryChatRepository } from '../repositories/memory/chat.js';
import { MemoryOpsRepository } from '../repositories/memory/ops.js';
import { MemoryReadRepository } from '../repositories/memory/reads.js';
import { MemoryStreamTicketRepository } from '../repositories/memory/realtime.js';
import { MemoryNoteRepository } from '../repositories/memory/notes.js';
import { MemoryTaskProposalRepository } from '../repositories/memory/task-proposals.js';
import { MemoryTaskRepository } from '../repositories/memory/tasks.js';
import { MemoryInvitationRepository } from '../repositories/memory/invitations.js';
import { MemoryNotificationRepository } from '../repositories/memory/notifications.js';
import {
  MemoryDataExportRepository,
  MemoryPrivacyRequestRepository,
} from '../repositories/memory/privacy.js';
import { MemoryTermsRepository } from '../repositories/memory/terms.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../repositories/memory/projects.js';
import { ActivityService } from '../services/activity.js';
import { AgentTokenSecrets } from '../services/agent-token-secrets.js';
import { AgentCallService } from '../services/agent-calls.js';
import { AgentActivityService } from '../services/agent-activity.js';
import { ClaudeCodeService } from '../services/claude-code.js';
import { AgentWorkService } from '../services/agent-work.js';
import { AgentTokenService } from '../services/agent-tokens.js';
import { AgreementRecorder, AgreementService } from '../services/agreements.js';
import { AssetService } from '../services/assets.js';
import { Authz } from '../services/authz.js';
import { ChatService } from '../services/chat.js';
import { EventRecorder } from '../services/events.js';
import { InvitationService } from '../services/invitations.js';
import { LifecycleService } from '../services/lifecycle.js';
import { ProjectPageService } from '../services/project-pages.js';
import { PublicPageService } from '../services/public-pages.js';
import { RoleService } from '../services/roles.js';
import { ApplicantNoteService } from '../services/applicant-notes.js';
import { KitService } from '../services/kits.js';
import { Approvals, ReviewService } from '../services/reviews.js';
import { CheckService, Checks } from '../services/checks.js';
import { AgentReviewService } from '../services/agent-reviews.js';
import { SubmissionService, TaskSubmissions } from '../services/submissions.js';
import { AccountService } from '../services/account.js';
import { ApplicationService } from '../services/applications.js';
import { DataExportService } from '../services/data-exports.js';
import { PersonalData } from '../services/personal-data.js';
import { PrivacyRequestService } from '../services/privacy-requests.js';
import { MembershipService } from '../services/memberships.js';
import { NotificationService } from '../services/notifications.js';
import { ProjectService } from '../services/projects.js';
import { OpsService } from '../services/ops.js';
import { ReadService } from '../services/reads.js';
import { RealtimeService } from '../services/realtime.js';
import { NoteService } from '../services/notes.js';
import { BriefFactsService } from '../services/brief-facts.js';
import { BriefService, WRITE_BRIEF_QUEUE } from '../services/briefs.js';
import { ProjectContextService } from '../services/project-context.js';
import { TaskProposalService } from '../services/task-proposals.js';
import { TaskService, TaskUnassigner } from '../services/tasks.js';
import { ProposalCanceller, TermsService } from '../services/terms.js';
import { FakeBriefWriter } from './brief-writer.js';
import { createMemoryEmail } from './email.js';
import { stubJobServices } from './jobs.js';
import type { MemoryIdentity } from './identity.js';
import { MemoryObjectStorage } from './memory-storage.js';
import { SequentialRefCodes } from './sequential-ref-codes.js';
import { TEST_WEB_ORIGIN } from './web-origin.js';

/** The API's public URL in tests: the memory store's signed URLs are on it. */
export const TEST_API_URL = 'http://localhost:4000';

/**
 * Projects, members, invitations, terms, agreements, the lifecycle, the project page, roles,
 * applications and members' kits, the activity feed, the board, chat, read state, realtime streams, files,
 * notifications, agent tokens and activity, the Claude Code commands, task proposals, notes and
 * briefs over the same memory store and unit of work as `identity`, as the container wires them. Briefs are worded by `briefWriter`, and their jobs
 * wait in `briefJobs` until drained. `mail` keeps the email they queue; `storage` the files
 * uploaded; `relayActivity` numbers recorded events, hints the realtime hub and delivers them to
 * the feed, as the relay would; `relayEvents` delivers them to notifications too.
 */
export type MemoryProjects = ReturnType<typeof createMemoryProjects>;

/** What a deployment can leave out (#32), for tests of how Troupe runs without it. */
export interface MemoryProjectsOptions {
  /** Email is turned off (`EMAIL_MODE=disabled`). */
  readonly emailDisabled?: boolean;
  /** Where files go instead of `storage`, such as no storage at all (`NoObjectStorage`). */
  readonly fileStorage?: ObjectStorage;
  /** Stripe, faked; null when payments are off (no `STRIPE_SECRET_KEY`). */
  readonly payments?: FakePayments | null;
}

export function createMemoryProjects(
  identity: MemoryIdentity,
  deps: { readonly clock: Clock; readonly ids: IdGenerator; readonly logger: Logger },
  options: MemoryProjectsOptions = {},
) {
  const { store, unitOfWork, users, outbox } = identity;
  const projectRepository = new MemoryProjectRepository(store, unitOfWork);
  const membershipRepository = new MemoryMembershipRepository(store);
  const repositories = { projects: projectRepository, memberships: membershipRepository };
  const authz = new Authz(repositories);
  const events = new EventRecorder({ outbox, ids: deps.ids, clock: deps.clock });
  const refCodes = new SequentialRefCodes();
  const incomeRepository = new MemoryIncomeRepository(store, unitOfWork);
  const ledgerRepository = new MemoryLedgerRepository(store, unitOfWork);
  const payoutAccountRepository = new MemoryPayoutAccountRepository(store, unitOfWork);
  const campaignRepository = new MemoryCampaignRepository(store, unitOfWork);
  const pledgeRepository = new MemoryPledgeRepository(store, unitOfWork);
  const offerRepository = new MemoryOfferRepository(store, unitOfWork);
  const purchaseRepository = new MemoryPurchaseRepository(store, unitOfWork);
  const settleUpRepository = new MemorySettleUpRepository(store, unitOfWork);
  const creditRepository = new MemoryCreditRepository(store, unitOfWork);
  const securityEventRepository = new MemorySecurityEventRepository(store, unitOfWork);
  const projects = new ProjectService({
    unitOfWork,
    ...repositories,
    income: incomeRepository,
    users,
    authz,
    events,
    refCodes,
    ...deps,
  });
  const termsRepository = new MemoryTermsRepository(store, unitOfWork);
  const proposals = new ProposalCanceller({ terms: termsRepository, events, clock: deps.clock });
  const cancelRequestRepository = new MemoryCancelRequestRepository(store, unitOfWork);
  const shipByWarningRepository = new MemoryShipByWarningRepository(store, unitOfWork);
  const cancelLapser = new CancelRequestLapser({
    cancelRequests: cancelRequestRepository,
    events,
    clock: deps.clock,
  });
  const costRepository = new MemoryCostRepository(store, unitOfWork);
  const contributionRepository = new MemoryContributionRepository(store, unitOfWork);
  // Shared costs' jobs (#43, #44): a test registers their handlers to run them.
  const costJobs = new MemoryJobQueue({
    ...deps,
    unitOfWork,
    queues: [
      fundCostJob,
      settleContributionJob,
      expireContributionCheckoutJob,
      releaseCostJob,
      refundContributionJob,
    ],
  });
  const costChangeRepository = new MemoryCostChangeRepository(store, unitOfWork);
  const costHistory = new CostHistory({ changes: costChangeRepository, ids: deps.ids });
  const contributionCanceller = new ContributionCanceller({
    costs: costRepository,
    contributions: contributionRepository,
    jobs: costJobs,
    history: costHistory,
  });
  const costLapser = new CostLapser({
    costs: costRepository,
    canceller: contributionCanceller,
    events,
    clock: deps.clock,
  });
  const agreementRepository = new MemoryAgreementRepository(store, unitOfWork);
  const roleRepository = new MemoryRoleRepository(store);
  const taskRepository = new MemoryTaskRepository(store);
  const submissionRepository = new MemorySubmissionRepository(store);
  const checks = new Checks({
    submissions: submissionRepository,
    tasks: taskRepository,
    projects: projectRepository,
    agreements: agreementRepository,
  });
  const approvals = new Approvals({
    submissions: submissionRepository,
    tasks: taskRepository,
    memberships: membershipRepository,
    checks,
    events,
    ...deps,
  });
  const terms = new TermsService({
    unitOfWork,
    terms: termsRepository,
    memberships: membershipRepository,
    roles: roleRepository,
    campaigns: campaignRepository,
    offers: offerRepository,
    authz,
    events,
    agreements: new AgreementRecorder({
      agreements: agreementRepository,
      memberships: membershipRepository,
      events,
      approvals,
      cancelRequests: cancelLapser,
      costs: costLapser,
      ids: deps.ids,
    }),
    ...deps,
  });
  const agreements = new AgreementService({ agreements: agreementRepository, authz });
  const activityRepository = new MemoryActivityRepository(store);
  const activity = new ActivityService({
    activities: activityRepository,
    projects: projectRepository,
    users,
    authz,
  });
  const hub = new MemoryRealtimeHub(deps.logger);
  /**
   * Numbers every event not yet relayed, tells the hub which streams moved, and hands the events
   * to the activity feed, each in a unit of its own.
   */
  async function relayActivity(): Promise<NumberedEvent[]> {
    const pending = await unitOfWork.run(() => outbox.sequencePending(1_000, deps.clock.now()));
    await hub.publish(pending.flatMap((event) => event.positions.map(({ stream }) => stream)));
    for (const event of pending) await unitOfWork.run(() => activity.record(event));
    await outbox.markRelayed(
      pending.map(({ id }) => id),
      deps.clock.now(),
    );
    return pending;
  }
  const creditGranter = new CreditGranter({
    credits: creditRepository,
    memberships: membershipRepository,
    users,
    roles: roleRepository,
    submissions: submissionRepository,
    agreements: agreementRepository,
    events,
    ids: deps.ids,
    clock: deps.clock,
  });
  const lifecycle = new LifecycleService({
    unitOfWork,
    ...repositories,
    agreements: agreementRepository,
    authz,
    proposals,
    cancelRequests: cancelLapser,
    costs: costLapser,
    credits: creditGranter,
    events,
    ...deps,
  });
  const pageVisitRepository = new MemoryPageVisitRepository(store, unitOfWork);
  const pages = new ProjectPageService({
    unitOfWork,
    projects: projectRepository,
    visits: pageVisitRepository,
    authz,
    events,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const roles = new RoleService({
    unitOfWork,
    roles: roleRepository,
    authz,
    events,
    ...deps,
  });
  const publicPages = new PublicPageService({
    unitOfWork,
    ...repositories,
    roles: roleRepository,
    visits: pageVisitRepository,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    offers: offerRepository,
    purchases: purchaseRepository,
    clock: deps.clock,
  });
  const taskSubmissions = new TaskSubmissions({
    submissions: submissionRepository,
    tasks: taskRepository,
    events,
    ...deps,
  });
  const tasks = new TaskService({
    unitOfWork,
    tasks: taskRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    authz,
    events,
    submissions: taskSubmissions,
    ...deps,
  });
  const opsRepository = new MemoryOpsRepository(store);
  const ops = new OpsService({
    unitOfWork,
    tasks: taskRepository,
    ops: opsRepository,
    memberships: membershipRepository,
    authz,
    events,
    ...deps,
  });
  const assetRepository = new MemoryAssetRepository(store);
  const storage = new MemoryObjectStorage({ publicUrl: TEST_API_URL, clock: deps.clock });
  const assets = new AssetService({
    unitOfWork,
    assets: assetRepository,
    tasks: taskRepository,
    storage: options.fileStorage ?? storage,
    authz,
    events,
    ...deps,
  });
  const submissions = new SubmissionService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    tasks: taskRepository,
    assets: assetRepository,
    memberships: membershipRepository,
    users,
    approvals,
    events,
    ...deps,
  });
  const reviews = new ReviewService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    tasks: taskRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    users,
    checks,
    approvals,
    events,
    ...deps,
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
    ...deps,
  });
  const agentReviews = new AgentReviewService({
    unitOfWork,
    authz,
    submissions: submissionRepository,
    agentReviews: new MemoryAgentReviewRepository(store),
    tasks: taskRepository,
    users,
    events,
    ...deps,
  });
  const applicationRepository = new MemoryApplicationRepository(store);
  const applications = new ApplicationService({
    unitOfWork,
    applications: applicationRepository,
    assets: assetRepository,
    ...repositories,
    roles: roleRepository,
    users,
    storage: options.fileStorage ?? storage,
    authz,
    events,
    proposals,
    refCodes,
    ...deps,
  });
  const applicantNoteRepository = new MemoryApplicantNoteRepository(store);
  const applicantNotes = new ApplicantNoteService({
    unitOfWork,
    authz,
    notes: applicantNoteRepository,
    applications: applicationRepository,
    users,
    events,
    ...deps,
  });
  const kitRepository = new MemoryKitRepository(store);
  const kits = new KitService({
    unitOfWork,
    authz,
    kits: kitRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    pageVisits: pageVisitRepository,
    applications: applicationRepository,
    pledges: pledgeRepository,
    events,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const chatRepository = new MemoryChatRepository(store);
  const chat = new ChatService({
    unitOfWork,
    chat: chatRepository,
    tasks: taskRepository,
    assets: assetRepository,
    memberships: membershipRepository,
    projects: projectRepository,
    users,
    authz,
    events,
    ...deps,
  });
  const agentWork = new AgentWorkService({
    unitOfWork,
    authz,
    tasks: taskRepository,
    projects: projectRepository,
    agreements: agreementRepository,
    board: tasks,
    chat,
    assets,
    ops,
  });
  const taskProposalRepository = new MemoryTaskProposalRepository(store);
  const taskProposals = new TaskProposalService({
    unitOfWork,
    authz,
    proposals: taskProposalRepository,
    tasks: taskRepository,
    chat: chatRepository,
    memberships: membershipRepository,
    board: tasks,
    notices: chat,
    events,
    ...deps,
  });
  const noteRepository = new MemoryNoteRepository(store);
  const notes = new NoteService({
    unitOfWork,
    authz,
    notes: noteRepository,
    tasks: taskRepository,
    users,
    events,
    ...deps,
  });
  const projectContext = new ProjectContextService({
    authz,
    memberships: membershipRepository,
    agreements: agreementRepository,
    tasks: taskRepository,
  });
  const briefFacts = new BriefFactsService({
    memberships: membershipRepository,
    tasks: taskRepository,
    proposals: taskProposalRepository,
    terms: termsRepository,
  });
  const briefRepository = new MemoryBriefRepository(store);
  const briefJobs = new MemoryJobQueue({ ...deps, unitOfWork, queues: [writeBriefJob] });
  const briefWriter = new FakeBriefWriter(unitOfWork);
  const briefRateLimits = new MemoryRateLimitStore();
  const briefs = new BriefService({
    unitOfWork,
    authz,
    briefs: briefRepository,
    projects: projectRepository,
    memberships: membershipRepository,
    facts: briefFacts,
    writer: briefWriter,
    chat,
    jobs: briefJobs,
    rateLimits: briefRateLimits,
    ...deps,
  });
  void briefJobs.work(WRITE_BRIEF_QUEUE, (payload, job) =>
    writeBriefJob.handle(payload, job, stubJobServices({ briefs })),
  );
  const readRepository = new MemoryReadRepository(store);
  const reads = new ReadService({
    unitOfWork,
    reads: readRepository,
    chat: chatRepository,
    authz,
    ...deps,
  });
  const members = new MembershipService({
    unitOfWork,
    ...repositories,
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
      clock: deps.clock,
    }),
    approvals,
    ...deps,
  });
  const streamTickets = new MemoryStreamTicketRepository(store);
  const realtime = new RealtimeService({
    tickets: streamTickets,
    outbox,
    memberships: membershipRepository,
    authz,
    hub,
    ...deps,
  });
  const mail = createMemoryEmail({
    ...deps,
    store,
    unitOfWork,
    disabled: options.emailDisabled,
  });
  const invitationRepository = new MemoryInvitationRepository(store, unitOfWork);
  const invitations = new InvitationService({
    unitOfWork,
    ...repositories,
    invitations: invitationRepository,
    users,
    authz,
    events,
    proposals,
    email: mail.email,
    refCodes,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const notificationRepository = new MemoryNotificationRepository(store);
  const notifications = new NotificationService({
    unitOfWork,
    notifications: notificationRepository,
    users,
    ...repositories,
    invitations: invitationRepository,
    terms: termsRepository,
    applications: applicationRepository,
    cancelRequests: cancelRequestRepository,
    events,
    email: mail.email,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const agentTokenRepository = new MemoryAgentTokenRepository(store);
  const agentToolCallRepository = new MemoryAgentToolCallRepository(store);
  const agentSessionRepository = new MemoryAgentSessionRepository(store, unitOfWork);
  const agentActivity = new AgentActivityService({
    unitOfWork,
    authz,
    sessions: agentSessionRepository,
    tasks: taskRepository,
    users,
    ...deps,
  });
  const agentCalls = new AgentCallService({
    unitOfWork,
    agentToolCalls: agentToolCallRepository,
    activity: agentActivity,
    ...deps,
  });
  const agentTokens = new AgentTokenService({
    unitOfWork,
    agentTokens: agentTokenRepository,
    users,
    projects: projectRepository,
    authz,
    events,
    // A pepper made for each test run, as no real token is ever checked against it.
    secrets: new AgentTokenSecrets(randomBytes(32).toString('base64url')),
    ...deps,
  });
  const claudeCode = new ClaudeCodeService({ agentTokens, board: tasks, apiUrl: TEST_API_URL });
  /**
   * Relays as `relayActivity` does, then hands the same events to the notification center, each
   * in a unit of its own, as its consumer would. The `notification.created` events that records
   * are relayed by the next call.
   */
  async function relayEvents(): Promise<void> {
    for (const event of await relayActivity()) {
      await unitOfWork.run(() => notifications.deliver(event));
    }
  }
  const payments = options.payments === undefined ? new FakePayments() : options.payments;
  // The ledger's jobs: a fee to record, and a sale paid after its project was cancelled (#144).
  const ledgerJobs = new MemoryJobQueue({
    ...deps,
    unitOfWork,
    queues: [recordFeeJob, refundSalesJob],
  });
  const ledger = new LedgerService({
    unitOfWork,
    authz,
    projects: projectRepository,
    agreements: agreementRepository,
    income: incomeRepository,
    ledger: ledgerRepository,
    pledges: pledgeRepository,
    payments,
    jobs: ledgerJobs,
    events,
    ...deps,
  });
  const reconciliationRepository = new MemoryReconciliationRepository(store);
  const reconciliations = new ReconciliationService({
    unitOfWork,
    authz,
    ledger,
    income: incomeRepository,
    reconciliations: reconciliationRepository,
    projects: projectRepository,
    payments,
    events,
    ...deps,
  });
  const payoutAccounts = new PayoutAccountService({
    unitOfWork,
    payoutAccounts: payoutAccountRepository,
    users,
    projects: projectRepository,
    agreements: agreementRepository,
    payments,
    events,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  // Pledges' jobs (#97, #98): a test registers their handlers to run them.
  const pledgeJobs = new MemoryJobQueue({
    ...deps,
    unitOfWork,
    queues: [releasePledgeCardJob, chargePledgeJob, refundPledgeJob],
  });
  const pledges = new PledgeService({
    unitOfWork,
    ...repositories,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    payments,
    email: mail.email,
    jobs: pledgeJobs,
    events,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const collection = new CollectionService({
    unitOfWork,
    projects: repositories.projects,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    incomes: incomeRepository,
    payments,
    checkouts: pledges,
    email: mail.email,
    jobs: pledgeJobs,
    events,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const campaigns = new CampaignService({
    unitOfWork,
    authz,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    terms: termsRepository,
    payments,
    collection,
    events,
    ...deps,
  });
  // Offers' jobs (#38, #144): a test registers their handlers to run them. Cancelling a project
  // queues the refund of its sales here.
  const offerJobs = new MemoryJobQueue({
    ...deps,
    unitOfWork,
    queues: [syncOfferJob, refundSalesJob],
  });
  const cancelRequests = new CancelRequestService({
    unitOfWork,
    authz,
    ...repositories,
    campaigns: campaignRepository,
    agreements: agreementRepository,
    ledger: ledgerRepository,
    cancelRequests: cancelRequestRepository,
    lapser: cancelLapser,
    costs: costLapser,
    jobs: offerJobs,
    warnings: shipByWarningRepository,
    proposals,
    events,
    ...deps,
  });
  const costs = new CostService({
    unitOfWork,
    authz,
    costs: costRepository,
    tasks: taskRepository,
    memberships: repositories.memberships,
    agreements: agreementRepository,
    maxCents: DEFAULT_COST_MAX_CENTS,
    contributions: contributionRepository,
    canceller: contributionCanceller,
    jobs: costJobs,
    history: costHistory,
    assets: assetRepository,
    events,
    ...deps,
  });
  const contributions = new ContributionService({
    unitOfWork,
    costs: costRepository,
    contributions: contributionRepository,
    projects: repositories.projects,
    ledger: ledgerRepository,
    payments,
    jobs: costJobs,
    history: costHistory,
    events,
    webUrl: TEST_WEB_ORIGIN,
    ...deps,
  });
  const costReleases = new CostReleaseService({
    unitOfWork,
    costs: costRepository,
    contributions: contributionRepository,
    projects: repositories.projects,
    payoutAccounts: payoutAccountRepository,
    ledger: ledgerRepository,
    lapser: costLapser,
    history: costHistory,
    payments,
    jobs: costJobs,
    events,
    ...deps,
  });
  const payoutRepository = new MemoryPayoutRepository(store, unitOfWork);
  const transferRepository = new MemoryTransferRepository(store, unitOfWork);
  const unwindRepository = new MemoryPayoutUnwindRepository(store, unitOfWork);
  // Payouts' jobs (#40): a test registers their handlers to run them.
  const payoutJobs = new MemoryJobQueue({
    ...deps,
    unitOfWork,
    queues: [sendPayoutJob, reverseTransferJob],
  });
  const payouts = new PayoutService({
    unitOfWork,
    authz,
    projects: projectRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    submissions: submissionRepository,
    costs: costRepository,
    ledger: ledgerRepository,
    payouts: payoutRepository,
    transfers: transferRepository,
    unwinds: unwindRepository,
    payoutAccounts: payoutAccountRepository,
    payments,
    jobs: payoutJobs,
    events,
    ...deps,
  });
  const money = new MoneyService({
    authz,
    projects: projectRepository,
    memberships: membershipRepository,
    users,
    agreements: agreementRepository,
    ledger: ledgerRepository,
    costs: costRepository,
    campaigns: campaignRepository,
    pledges: pledgeRepository,
    payouts: payoutRepository,
    transfers: transferRepository,
    unwinds: unwindRepository,
    settleUps: settleUpRepository,
    previews: payouts,
  });
  const offers = new OfferService({
    unitOfWork,
    authz,
    offers: offerRepository,
    projects: projectRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    terms: termsRepository,
    incomes: incomeRepository,
    purchases: purchaseRepository,
    payments,
    jobs: offerJobs,
    events,
    ...deps,
    webUrl: TEST_WEB_ORIGIN,
  });
  const settleUps = new SettleUpService({
    unitOfWork,
    authz,
    settleUps: settleUpRepository,
    projects: projectRepository,
    memberships: membershipRepository,
    agreements: agreementRepository,
    assets: assetRepository,
    payments,
    events,
    ...deps,
    webUrl: TEST_WEB_ORIGIN,
  });
  const credits = new CreditService({
    unitOfWork,
    credits: creditRepository,
    ledger: ledgerRepository,
    projects: projectRepository,
    webUrl: TEST_WEB_ORIGIN,
    users,
    memberships: membershipRepository,
    applications: applicationRepository,
    clock: deps.clock,
    logger: deps.logger,
  });
  const securityEvents = new SecurityEventService({
    unitOfWork,
    securityEvents: securityEventRepository,
    users,
    logger: deps.logger,
  });
  // Privacy (#58): exports, deleting an account, requests by email. A test registers the jobs'
  // handlers to run them.
  const privacyJobs = new MemoryJobQueue({
    ...deps,
    unitOfWork,
    queues: [buildDataExportJob, deleteIdentityJob],
  });
  const dataExportRepository = new MemoryDataExportRepository(store, unitOfWork);
  const privacyRequestRepository = new MemoryPrivacyRequestRepository(store, unitOfWork);
  const personalData = new PersonalData({
    users,
    memberships: membershipRepository,
    projects: projectRepository,
    roles: roleRepository,
    applications: applicationRepository,
    assets: assetRepository,
    chat: chatRepository,
    tasks: taskRepository,
    submissions: submissionRepository,
    settleUps: settleUpRepository,
    contributions: contributionRepository,
    transfers: transferRepository,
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
    email: mail.email,
    jobs: privacyJobs,
    events,
    ...deps,
    webUrl: TEST_WEB_ORIGIN,
  });
  const account = new AccountService({
    unitOfWork,
    users,
    userSync: identity.userSync,
    chat,
    identity: identity.provider,
    jobs: privacyJobs,
    logger: deps.logger,
  });
  const privacyRequests = new PrivacyRequestService({
    unitOfWork,
    requests: privacyRequestRepository,
    pledges: pledgeRepository,
    backers: pledges,
    campaigns: campaignRepository,
    projects: projectRepository,
    income: incomeRepository,
    invitations: invitationRepository,
    email: mail.email,
    emailEnabled: options.emailDisabled !== true,
    ...deps,
    webUrl: TEST_WEB_ORIGIN,
  });

  return {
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
    activity,
    tasks,
    ops,
    submissions,
    reviews,
    checks: checkService,
    agentReviews,
    chat,
    reads,
    realtime,
    assets,
    notifications,
    agentTokens,
    agentCalls,
    agentActivity,
    claudeCode,
    agentWork,
    taskProposals,
    notes,
    projectContext,
    briefFacts,
    briefs,
    briefJobs,
    briefWriter,
    relayActivity,
    relayEvents,
    /** Records events as services do, for tests of what an event alone causes. */
    events,
    projectRepository,
    membershipRepository,
    invitationRepository,
    termsRepository,
    agreementRepository,
    activityRepository,
    taskRepository,
    opsRepository,
    submissionRepository,
    chatRepository,
    readRepository,
    assetRepository,
    notificationRepository,
    agentTokenRepository,
    agentToolCallRepository,
    agentSessionRepository,
    taskProposalRepository,
    noteRepository,
    briefRepository,
    roleRepository,
    applicationRepository,
    applicantNoteRepository,
    kitRepository,
    pageVisitRepository,
    incomeRepository,
    ledgerRepository,
    reconciliationRepository,
    payoutAccountRepository,
    payoutAccounts,
    campaignRepository,
    pledgeRepository,
    campaigns,
    pledges,
    collection,
    cancelRequests,
    cancelRequestRepository,
    shipByWarningRepository,
    costs,
    costRepository,
    contributions,
    contributionRepository,
    costReleases,
    payouts,
    money,
    offers,
    offerRepository,
    purchaseRepository,
    offerJobs,
    settleUps,
    settleUpRepository,
    credits,
    creditRepository,
    creditGranter,
    securityEvents,
    securityEventRepository,
    payoutRepository,
    transferRepository,
    unwindRepository,
    payoutJobs,
    costChangeRepository,
    costHistory,
    costJobs,
    pledgeJobs,
    ledger,
    ledgerJobs,
    reconciliations,
    payments,
    storage,
    streamTickets,
    hub,
    outbox,
    mail,
    authz,
    refCodes,
    unitOfWork,
    dataExports,
    dataExportRepository,
    privacyRequests,
    privacyRequestRepository,
    account,
    personalData,
    privacyJobs,
    clock: deps.clock,
    ids: deps.ids,
  };
}

/**
 * Puts a user in a project directly, for tests that need a second member before invitations
 * (#15) can add one. They join now by the bundle's clock, with the next id, so members added
 * later list later.
 */
export async function addMember(
  memory: MemoryProjects,
  projectId: string,
  userId: string,
  role: Role = 'member',
  roleId: string | null = null,
): Promise<Membership> {
  const membership: Membership = {
    id: memory.ids.next(),
    projectId,
    userId,
    role,
    roleId,
    refCode: memory.refCodes.next(),
    showOnPage: false,
    joinedAt: memory.clock.now(),
    leftAt: null,
  };
  await memory.membershipRepository.insert(membership);
  return membership;
}
