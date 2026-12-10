import type { JobServices } from '../jobs/services.js';

/**
 * Job services for a test: the ones it passes, and an empty stand-in for each of the others, so
 * a job that calls one the test did not expect fails with a TypeError.
 */
export function stubJobServices(services: Partial<JobServices> = {}): JobServices {
  const unused = {} as never;
  return {
    maintenance: unused,
    events: unused,
    email: unused,
    memberships: unused,
    invitations: unused,
    activity: unused,
    assets: unused,
    notifications: unused,
    agentTokens: unused,
    briefs: unused,
    kits: unused,
    stripeEvents: unused,
    ledger: unused,
    reconciliations: unused,
    payoutAccounts: unused,
    pledges: unused,
    collection: unused,
    cancelRequests: unused,
    contributions: unused,
    costReleases: unused,
    payouts: unused,
    offers: unused,
    settleUps: unused,
    credits: unused,
    securityEvents: unused,
    applications: unused,
    dataExports: unused,
    account: unused,
    operator: unused,
    ...services,
  };
}
