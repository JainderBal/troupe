import type { ActivityService } from '../services/activity.js';
import type { AgentTokenService } from '../services/agent-tokens.js';
import type { AssetService } from '../services/assets.js';
import type { BriefService } from '../services/briefs.js';
import type { CancelRequestService } from '../services/cancel-requests.js';
import type { CollectionService } from '../services/collection.js';
import type { ContributionService } from '../services/contributions.js';
import type { CostReleaseService } from '../services/cost-releases.js';
import type { EmailService } from '../services/email/email-service.js';
import type { EventConsumption } from '../services/events.js';
import type { InvitationService } from '../services/invitations.js';
import type { KitService } from '../services/kits.js';
import type { LedgerService } from '../services/ledger.js';
import type { MaintenanceService } from '../services/maintenance.js';
import type { MembershipService } from '../services/memberships.js';
import type { NotificationService } from '../services/notifications.js';
import type { OfferService } from '../services/offers.js';
import type { ReconciliationService } from '../services/reconciliations.js';
import type { PayoutAccountService } from '../services/payout-accounts.js';
import type { PayoutService } from '../services/payouts.js';
import type { PledgeService } from '../services/pledges.js';
import type { StripeEventService } from '../services/stripe-events.js';

/** The services job handlers may call. The composition root builds them. */
export interface JobServices {
  readonly maintenance: MaintenanceService;
  readonly events: EventConsumption;
  readonly email: EmailService;
  readonly memberships: MembershipService;
  readonly invitations: InvitationService;
  readonly activity: ActivityService;
  readonly assets: AssetService;
  readonly notifications: NotificationService;
  readonly agentTokens: AgentTokenService;
  readonly briefs: BriefService;
  readonly kits: KitService;
  readonly stripeEvents: StripeEventService;
  readonly ledger: LedgerService;
  readonly reconciliations: ReconciliationService;
  readonly payoutAccounts: PayoutAccountService;
  readonly pledges: PledgeService;
  readonly collection: CollectionService;
  readonly cancelRequests: CancelRequestService;
  readonly contributions: ContributionService;
  readonly costReleases: CostReleaseService;
  readonly payouts: PayoutService;
  readonly offers: OfferService;
}
