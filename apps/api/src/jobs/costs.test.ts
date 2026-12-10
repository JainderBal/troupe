import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { CostReleaseService } from '../services/cost-releases.js';
import { stubJobServices } from '../testing/jobs.js';
import {
  costReleasesConsumer,
  refundContributionJob,
  releaseCostJob,
  sweepCostsJob,
} from './costs.js';
import { EVENT_CONSUMERS, JOBS, jobsWith, queueSpecs } from './index.js';

const COST_ID = '00000000-0000-7000-8000-000000000001';
const PROJECT_ID = '00000000-0000-7000-8000-000000000002';
const CONTRIBUTION_ID = '00000000-0000-7000-8000-000000000003';
const USER_ID = '00000000-0000-7000-8000-000000000004';
const EVENT_ID = '00000000-0000-7000-8000-000000000005';

function context(name: string) {
  return { id: 'j1', name, attempt: 1, signal: AbortSignal.abort() };
}

/** A release service whose every method only records that it ran. */
function service() {
  const calls = {
    release: vi.fn(() => Promise.resolve()),
    refund: vi.fn(() => Promise.resolve()),
    sweep: vi.fn(() => Promise.resolve({ lapsed: 0, reminded: 0, restarted: 0, failed: 0 })),
    queueReleases: vi.fn(() => Promise.resolve(1)),
  };
  return { calls, costReleases: calls as unknown as CostReleaseService };
}

/** What a payout account's change looks like to a consumer. */
function accountChanged(payload: Record<string, unknown>): NumberedEvent {
  return {
    id: EVENT_ID,
    type: 'payout_account.updated',
    projectId: null,
    actorId: USER_ID,
    payload,
  } as unknown as NumberedEvent;
}

describe('cost jobs (#44)', () => {
  it('are registered, each with its retries, the sweep hourly', () => {
    expect(JOBS.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['cost.release', 'contribution.refund', 'cost.sweep']),
    );
    expect(queueSpecs([releaseCostJob, refundContributionJob, sweepCostsJob])).toEqual([
      expect.objectContaining({ name: 'cost.release', attempts: 10, retryDelaySeconds: 60 }),
      expect.objectContaining({ name: 'contribution.refund', attempts: 10, retryDelaySeconds: 60 }),
      expect.objectContaining({ name: 'cost.sweep', attempts: 1, timeoutSeconds: 300 }),
    ]);
    expect(sweepCostsJob).toMatchObject({ cron: '53 * * * *' });
  });

  it("release a cost's money, refund a share, and sweep", async () => {
    const { calls, costReleases } = service();
    const services = stubJobServices({ costReleases });
    await releaseCostJob.handle(
      { projectId: PROJECT_ID, costId: COST_ID },
      context(releaseCostJob.name),
      services,
    );
    await refundContributionJob.handle(
      { contributionId: CONTRIBUTION_ID },
      context(refundContributionJob.name),
      services,
    );
    await sweepCostsJob.handle({}, context(sweepCostsJob.name), services);
    expect(calls.release).toHaveBeenCalledWith(PROJECT_ID, COST_ID);
    expect(calls.refund).toHaveBeenCalledWith(CONTRIBUTION_ID);
    expect(calls.sweep).toHaveBeenCalledOnce();
  });

  it('refuse a payload that names no cost or share', async () => {
    const { calls, costReleases } = service();
    const services = stubJobServices({ costReleases });
    await expect(
      releaseCostJob.handle({ projectId: PROJECT_ID }, context(releaseCostJob.name), services),
    ).rejects.toThrow();
    await expect(
      refundContributionJob.handle(
        { contributionId: 'ch_1' },
        context(refundContributionJob.name),
        services,
      ),
    ).rejects.toThrow();
    expect(calls.release).not.toHaveBeenCalled();
    expect(calls.refund).not.toHaveBeenCalled();
  });
});

describe('costReleasesConsumer', () => {
  it('sends what was held for a buyer once their payout account can receive it, once per change', async () => {
    const { calls, costReleases } = service();
    const services = stubJobServices({ costReleases });
    await costReleasesConsumer.handle(
      accountChanged({ from: 'restricted', status: 'enabled' }),
      services,
    );
    expect(calls.queueReleases).toHaveBeenCalledWith(USER_ID, EVENT_ID);
  });

  it('does nothing while the account still cannot receive money', async () => {
    const { calls, costReleases } = service();
    const services = stubJobServices({ costReleases });
    for (const status of ['onboarding', 'restricted', 'disabled']) {
      await costReleasesConsumer.handle(accountChanged({ from: 'enabled', status }), services);
    }
    expect(calls.queueReleases).not.toHaveBeenCalled();
  });

  it('refuses an event without its status: a bug, retried and then failed', async () => {
    const { calls, costReleases } = service();
    await expect(
      costReleasesConsumer.handle(accountChanged({}), stubJobServices({ costReleases })),
    ).rejects.toThrow();
    expect(calls.queueReleases).not.toHaveBeenCalled();
  });

  it('runs on its own queue, among the consumers', () => {
    expect(costReleasesConsumer.types).toEqual(['payout_account.updated']);
    expect(EVENT_CONSUMERS).toContain(costReleasesConsumer);
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toContain('events.cost-releases');
  });
});
