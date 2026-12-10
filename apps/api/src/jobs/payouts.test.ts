import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { PayoutService } from '../services/payouts.js';
import { stubJobServices } from '../testing/jobs.js';
import { EVENT_CONSUMERS, JOBS, jobsWith, queueSpecs } from './index.js';
import { payoutsConsumer, reverseTransferJob, sendPayoutJob, sweepPayoutsJob } from './payouts.js';

const PROJECT_ID = '00000000-0000-7000-8000-000000000001';
const PAYOUT_ID = '00000000-0000-7000-8000-000000000002';
const REVERSAL_ID = '00000000-0000-7000-8000-000000000003';
const INCOME_ID = '00000000-0000-7000-8000-000000000004';
const USER_ID = '00000000-0000-7000-8000-000000000005';
const EVENT_ID = '00000000-0000-7000-8000-000000000006';

function context(name: string) {
  return { id: 'j1', name, attempt: 1, signal: AbortSignal.abort() };
}

/** A payout service whose every method only records that it ran. */
function service() {
  const calls = {
    send: vi.fn(() => Promise.resolve()),
    reverse: vi.fn(() => Promise.resolve()),
    sweep: vi.fn(() => Promise.resolve({ restarted: 0, reminded: 0, failed: 0 })),
    proposeOnCompletion: vi.fn(() => Promise.resolve(1)),
    incomeChanged: vi.fn(() => Promise.resolve()),
    releaseHeld: vi.fn(() => Promise.resolve(1)),
  };
  return { calls, services: stubJobServices({ payouts: calls as unknown as PayoutService }) };
}

function event(
  type: string,
  payload: Record<string, unknown>,
  projectId: string | null = PROJECT_ID,
): NumberedEvent {
  return { id: EVENT_ID, type, projectId, actorId: USER_ID, payload } as unknown as NumberedEvent;
}

describe('payout jobs (#40)', () => {
  it('are registered, each with its retries, the sweep hourly', () => {
    expect(JOBS.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['payout.send', 'payout.reverse', 'payout.sweep']),
    );
    expect(queueSpecs([sendPayoutJob, reverseTransferJob, sweepPayoutsJob])).toEqual([
      expect.objectContaining({ name: 'payout.send', attempts: 10, retryDelaySeconds: 60 }),
      expect.objectContaining({ name: 'payout.reverse', attempts: 10, retryDelaySeconds: 60 }),
      expect.objectContaining({ name: 'payout.sweep', attempts: 1, timeoutSeconds: 300 }),
    ]);
    expect(sweepPayoutsJob).toMatchObject({ cron: '47 * * * *' });
  });

  it("send a payout's transfers, take back a member's part, and sweep", async () => {
    const { calls, services } = service();
    await sendPayoutJob.handle(
      { projectId: PROJECT_ID, payoutId: PAYOUT_ID },
      context(sendPayoutJob.name),
      services,
    );
    await reverseTransferJob.handle(
      { reversalId: REVERSAL_ID },
      context(reverseTransferJob.name),
      services,
    );
    await sweepPayoutsJob.handle({}, context(sweepPayoutsJob.name), services);
    expect(calls.send).toHaveBeenCalledWith(PROJECT_ID, PAYOUT_ID);
    expect(calls.reverse).toHaveBeenCalledWith(REVERSAL_ID);
    expect(calls.sweep).toHaveBeenCalledOnce();
  });

  it('refuse a payload that names no payout or reversal', async () => {
    const { calls, services } = service();
    await expect(
      sendPayoutJob.handle({ projectId: PROJECT_ID }, context(sendPayoutJob.name), services),
    ).rejects.toThrow();
    await expect(
      reverseTransferJob.handle(
        { reversalId: 'trr_1' },
        context(reverseTransferJob.name),
        services,
      ),
    ).rejects.toThrow();
    expect(calls.send).not.toHaveBeenCalled();
    expect(calls.reverse).not.toHaveBeenCalled();
  });
});

describe('payoutsConsumer', () => {
  it('proposes the first payout as a project is completed', async () => {
    const { calls, services } = service();
    await payoutsConsumer.handle(event('project.completed', {}), services);
    expect(calls.proposeOnCompletion).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('works payouts out again when income is recorded or changes', async () => {
    const { calls, services } = service();
    await payoutsConsumer.handle(event('income.recorded', { incomeId: INCOME_ID }), services);
    await payoutsConsumer.handle(
      event('income.updated', { incomeId: INCOME_ID, status: 'partially_refunded' }),
      services,
    );
    expect(calls.incomeChanged.mock.calls).toEqual([
      [PROJECT_ID, INCOME_ID],
      [PROJECT_ID, INCOME_ID],
    ]);
    await expect(
      payoutsConsumer.handle(event('income.updated', { incomeId: 'ch_1' }), services),
    ).rejects.toThrow();
  });

  it('sends what was held for someone once their payout account can receive it', async () => {
    const { calls, services } = service();
    const changed = (status: string) =>
      event('payout_account.updated', { from: 'onboarding', status }, null);
    for (const status of ['onboarding', 'restricted', 'disabled']) {
      await payoutsConsumer.handle(changed(status), services);
    }
    expect(calls.releaseHeld).not.toHaveBeenCalled();
    await payoutsConsumer.handle(changed('enabled'), services);
    expect(calls.releaseHeld).toHaveBeenCalledWith(USER_ID, EVENT_ID);
  });

  it('runs on its own queue, among the consumers', () => {
    expect(payoutsConsumer.types).toEqual([
      'project.completed',
      'income.recorded',
      'income.updated',
      'payout_account.updated',
    ]);
    expect(EVENT_CONSUMERS).toContain(payoutsConsumer);
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toContain('events.payouts');
  });
});
