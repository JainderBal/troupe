import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { PayoutAccountService } from '../services/payout-accounts.js';
import { stubJobServices } from '../testing/jobs.js';
import { EVENT_CONSUMERS, jobsWith } from './index.js';
import { payoutAccountsConsumer } from './payout-accounts.js';

const PROJECT = '00000000-0000-7000-8000-000000000001';
const PROPOSAL = '00000000-0000-7000-8000-000000000002';

function services() {
  const remindPayees = vi.fn(() => Promise.resolve([]));
  const payoutAccounts = { remindPayees } as unknown as PayoutAccountService;
  return { remindPayees, services: stubJobServices({ payoutAccounts }) };
}

describe('payoutAccountsConsumer', () => {
  it('reminds the members accepted terms pay to set up their payout account', async () => {
    const { remindPayees, services: jobServices } = services();
    const event = {
      type: 'terms.accepted',
      projectId: PROJECT,
      payload: { proposalId: PROPOSAL, version: 2 },
    } as unknown as NumberedEvent;

    await payoutAccountsConsumer.handle(event, jobServices);

    expect(remindPayees).toHaveBeenCalledWith(PROJECT, PROPOSAL);
  });

  it('refuses an event without its proposal: a bug, retried and then failed', async () => {
    const { remindPayees, services: jobServices } = services();
    const event = { type: 'terms.accepted', projectId: PROJECT, payload: {} } as NumberedEvent;

    await expect(payoutAccountsConsumer.handle(event, jobServices)).rejects.toThrow();
    expect(remindPayees).not.toHaveBeenCalled();
  });

  it('runs on its own queue, among the consumers', () => {
    expect(payoutAccountsConsumer.types).toEqual(['terms.accepted']);
    expect(EVENT_CONSUMERS).toContain(payoutAccountsConsumer);
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toContain('events.payout-accounts');
  });
});
