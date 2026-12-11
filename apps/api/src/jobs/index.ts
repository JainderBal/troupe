import type { QueueSpec } from '../ports/jobs.js';
import { activityConsumer } from './activity.js';
import { agentTokensConsumer } from './agent-tokens.js';
import { creditsConsumer } from './credits.js';
import { securityEventsConsumer } from './security-events.js';
import { cleanUpAssetsJob } from './assets.js';
import { sweepBriefsJob, writeBriefJob } from './briefs.js';
import { sweepShipByJob } from './cancel-requests.js';
import { chargePledgeJob, refundPledgeJob, sweepCampaignsJob } from './collection.js';
import { consumerJob, type EventConsumer } from './consumers.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
  sweepContributionsJob,
} from './contributions.js';
import {
  costReleasesConsumer,
  refundContributionJob,
  releaseCostJob,
  sweepCostsJob,
} from './costs.js';
import type { DefinedJob } from './definition.js';
import { sendEmailJob } from './email.js';
import { expireInvitationsJob } from './invitations.js';
import { remindReleaseJob } from './kits.js';
import { reconcileLedgerJob, recordFeeJob } from './ledger.js';
import { purgeExpiredJob } from './maintenance.js';
import { membershipsConsumer } from './memberships.js';
import { notificationsConsumer } from './notifications.js';
import { refundSalesJob, syncOfferJob } from './offers.js';
import { remindSettleUpsJob } from './settle-ups.js';
import { payoutAccountsConsumer } from './payout-accounts.js';
import { payoutsConsumer, reverseTransferJob, sendPayoutJob, sweepPayoutsJob } from './payouts.js';
import { releasePledgeCardJob } from './pledges.js';
import { dispatchStripeEventJob } from './stripe-events.js';
import {
  applicationsConsumer,
  buildDataExportJob,
  dataExportsConsumer,
  deleteIdentityJob,
} from './privacy.js';
import { alertJob, moneyCheckJob, watchJob } from './operator.js';

/**
 * Every consumer of domain events. Features add theirs: memberships (#14), activity (#18),
 * notifications (#25), agent tokens (#26), credits (#101), security events (#57), payout accounts
 * (#37), cost releases (#44), payouts (#40), applications and data exports (#58). Realtime (#23)
 * reads the outbox itself.
 */
export const EVENT_CONSUMERS: readonly EventConsumer[] = [
  membershipsConsumer,
  activityConsumer,
  notificationsConsumer,
  agentTokensConsumer,
  creditsConsumer,
  securityEventsConsumer,
  payoutAccountsConsumer,
  costReleasesConsumer,
  payoutsConsumer,
  applicationsConsumer,
  dataExportsConsumer,
];

/** The jobs a worker runs with these event consumers: the fixed jobs plus one per consumer. */
export function jobsWith(consumers: readonly EventConsumer[]): readonly DefinedJob[] {
  return [
    purgeExpiredJob,
    sendEmailJob,
    expireInvitationsJob,
    cleanUpAssetsJob,
    sweepBriefsJob,
    writeBriefJob,
    remindReleaseJob,
    dispatchStripeEventJob,
    recordFeeJob,
    reconcileLedgerJob,
    releasePledgeCardJob,
    sweepCampaignsJob,
    chargePledgeJob,
    refundPledgeJob,
    sweepShipByJob,
    fundCostJob,
    settleContributionJob,
    expireContributionCheckoutJob,
    sweepContributionsJob,
    releaseCostJob,
    refundContributionJob,
    sweepCostsJob,
    sendPayoutJob,
    reverseTransferJob,
    sweepPayoutsJob,
    syncOfferJob,
    refundSalesJob,
    remindSettleUpsJob,
    buildDataExportJob,
    deleteIdentityJob,
    watchJob,
    alertJob,
    moneyCheckJob,
    ...consumers.map(consumerJob),
  ];
}

/** Every job the worker runs. A new job is added here (or as a consumer) and nowhere else. */
export const JOBS: readonly DefinedJob[] = jobsWith(EVENT_CONSUMERS);

/** The queue of each job, for queue adapters, which create queues before handlers exist. */
export function queueSpecs(jobs: readonly DefinedJob[]): QueueSpec[] {
  return jobs.map(({ name, attempts, retryDelaySeconds, timeoutSeconds, batchSize }) => ({
    name,
    attempts,
    retryDelaySeconds,
    timeoutSeconds,
    batchSize: batchSize ?? 1,
  }));
}
