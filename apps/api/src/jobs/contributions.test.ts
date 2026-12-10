import { describe, expect, it, vi } from 'vitest';
import type { ContributionService } from '../services/contributions.js';
import { stubJobServices } from '../testing/jobs.js';
import {
  expireContributionCheckoutJob,
  fundCostJob,
  settleContributionJob,
  sweepContributionsJob,
} from './contributions.js';
import { JOBS, queueSpecs } from './index.js';

const COST_ID = '00000000-0000-7000-8000-000000000001';
const PROJECT_ID = '00000000-0000-7000-8000-000000000002';
const CONTRIBUTION_ID = '00000000-0000-7000-8000-000000000003';

function context(name: string) {
  return { id: 'j1', name, attempt: 1, signal: AbortSignal.abort() };
}

/** A contribution service whose every method only records that it ran. */
function service() {
  const calls = {
    fund: vi.fn(() => Promise.resolve()),
    settle: vi.fn(() => Promise.resolve()),
    expireCheckout: vi.fn(() => Promise.resolve()),
    sweep: vi.fn(() => Promise.resolve()),
  };
  return { calls, contributions: calls as unknown as ContributionService };
}

describe('contribution jobs (#43)', () => {
  it('are registered, each with its retries', () => {
    expect(JOBS.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'cost.fund',
        'contribution.settle',
        'contribution.expire-checkout',
        'contribution.sweep',
      ]),
    );
    expect(
      queueSpecs([
        fundCostJob,
        settleContributionJob,
        expireContributionCheckoutJob,
        sweepContributionsJob,
      ]),
    ).toEqual([
      expect.objectContaining({ name: 'cost.fund', attempts: 5, retryDelaySeconds: 30 }),
      expect.objectContaining({ name: 'contribution.settle', attempts: 10, retryDelaySeconds: 60 }),
      expect.objectContaining({ name: 'contribution.expire-checkout', attempts: 5 }),
      expect.objectContaining({ name: 'contribution.sweep', attempts: 1, timeoutSeconds: 300 }),
    ]);
    expect(sweepContributionsJob).toMatchObject({ cron: '41 * * * *' });
  });

  it("ask for a cost's shares, settle a payment, and end a Checkout", async () => {
    const { calls, contributions } = service();
    const services = stubJobServices({ contributions });
    await fundCostJob.handle(
      { projectId: PROJECT_ID, costId: COST_ID },
      context(fundCostJob.name),
      services,
    );
    await settleContributionJob.handle(
      { contributionId: CONTRIBUTION_ID, paymentIntentId: 'pi_test_1' },
      context(settleContributionJob.name),
      services,
    );
    await expireContributionCheckoutJob.handle(
      { contributionId: CONTRIBUTION_ID },
      context(expireContributionCheckoutJob.name),
      services,
    );
    await sweepContributionsJob.handle({}, context(sweepContributionsJob.name), services);
    expect(calls.fund).toHaveBeenCalledWith(PROJECT_ID, COST_ID);
    expect(calls.settle).toHaveBeenCalledWith(CONTRIBUTION_ID, 'pi_test_1');
    expect(calls.expireCheckout).toHaveBeenCalledWith(CONTRIBUTION_ID);
    expect(calls.sweep).toHaveBeenCalledOnce();
  });

  it('refuse a payload that names no payment', async () => {
    const { calls, contributions } = service();
    await expect(
      settleContributionJob.handle(
        { contributionId: CONTRIBUTION_ID, paymentIntentId: 'ch_test_1' },
        context(settleContributionJob.name),
        stubJobServices({ contributions }),
      ),
    ).rejects.toThrow();
    expect(calls.settle).not.toHaveBeenCalled();
  });
});
