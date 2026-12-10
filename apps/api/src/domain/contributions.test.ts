import { describe, expect, it } from 'vitest';
import {
  allPaid,
  allRefunded,
  assertPayable,
  cancelledContribution,
  CHECKOUT_LIFETIME_MS,
  CHECKOUT_MIN_LIFETIME_MS,
  checkoutExpiresAt,
  checkoutReusable,
  type Contribution,
  contributionNotFound,
  contributionsOf,
  openedContribution,
  paidContribution,
  refundedContribution,
  releasedContribution,
  reminderDue,
  remindedContribution,
  reservedContribution,
  settled,
  settledContribution,
} from './contributions.js';
import { approvedCost, cancelledCost, type Cost, fundingCost, newCost } from './costs.js';

const NOW = new Date('2026-12-10T10:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const [ADA, GRACE, LINUS] = ['ada', 'grace', 'linus'];

function after(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}

/** $300 for the studio, two weeks to pay; Grace buys it. Shares as given, a third each by default. */
function approved(
  shares: readonly { readonly userId: string; readonly amountCents: number }[] = [
    { userId: ADA, amountCents: 10_000 },
    { userId: GRACE, amountCents: 10_000 },
    { userId: LINUS, amountCents: 10_000 },
  ],
): Cost {
  const proposed = newCost({
    id: 'cost-1',
    projectId: 'project-1',
    taskId: 'task-1',
    proposedBy: GRACE,
    byHand: true,
    currency: 'usd',
    terms: {
      purpose: 'Studio rental',
      totalCents: shares.reduce((sum, { amountCents }) => sum + amountCents, 0),
      deadline: after(14 * DAY),
      buyerId: GRACE,
      receiptRequired: false,
      shares,
    },
    now: NOW,
  });
  return approvedCost(proposed, ADA, NOW);
}

function asked(cost = approved()): Contribution[] {
  let next = 0;
  return contributionsOf(cost, () => `contribution-${String((next += 1))}`, NOW);
}

describe('contributionsOf', () => {
  it('asks everyone with a share for it, but the buyer, who pays the vendor', () => {
    const [ada, linus, ...rest] = asked();
    expect(rest).toEqual([]);
    expect(ada).toEqual({
      id: 'contribution-1',
      costId: 'cost-1',
      projectId: 'project-1',
      userId: ADA,
      amountCents: 10_000,
      currency: 'usd',
      status: 'requested',
      checkoutSessionId: null,
      checkoutExpiresAt: null,
      payAttempts: 0,
      paymentIntentId: null,
      chargeId: null,
      feeCents: null,
      paidAt: null,
      remindedOn: null,
      cancelledAt: null,
      transferId: null,
      releasedAt: null,
      refundId: null,
      refundedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(linus).toMatchObject({ id: 'contribution-2', userId: LINUS, amountCents: 10_000 });
  });

  it('asks nobody for a share of nothing, nor anyone when the buyer pays it all', () => {
    const someShares = approved([
      { userId: ADA, amountCents: 0 },
      { userId: GRACE, amountCents: 20_000 },
      { userId: LINUS, amountCents: 10_000 },
    ]);
    expect(asked(someShares).map(({ userId }) => userId)).toEqual([LINUS]);
    const buyerPays = approved([
      { userId: ADA, amountCents: 0 },
      { userId: GRACE, amountCents: 30_000 },
      { userId: LINUS, amountCents: 0 },
    ]);
    expect(asked(buyerPays)).toEqual([]);
  });
});

describe('paying a share', () => {
  const funding = () => fundingCost(approved(), NOW);

  it('is open while it is asked for, its cost collects, and its deadline is ahead', () => {
    const [share] = asked();
    expect(() => {
      assertPayable(share!, funding(), after(14 * DAY - 1));
    }).not.toThrow();
  });

  it('is closed once paid, cancelled, or past the deadline, or before its cost collects', () => {
    const [share] = asked();
    const cost = funding();
    const codes = [
      [paidContribution(share!, 'pi_1', NOW), cost, NOW],
      [cancelledContribution(share!, NOW), cost, NOW],
      [share!, approved(), NOW],
      [share!, cancelledCost(cost, GRACE, 'Not needed.', NOW), NOW],
      [share!, cost, after(14 * DAY)],
    ].map(([contribution, at, when]) => {
      try {
        assertPayable(contribution as Contribution, at as Cost, when as Date);
        return null;
      } catch (error) {
        return (error as { code: string }).code;
      }
    });
    expect(codes).toEqual([
      'contribution_paid',
      'contribution_closed',
      'contribution_closed',
      'contribution_closed',
      'cost_deadline_passed',
    ]);
    expect(contributionNotFound()).toMatchObject({ code: 'contribution_not_found' });
  });

  it('opens a Checkout for a day, or until the deadline, but never for less than Stripe allows', () => {
    const deadline = (ms: number) => ({ deadline: after(ms) });
    expect(checkoutExpiresAt(deadline(14 * DAY), NOW)).toEqual(after(CHECKOUT_LIFETIME_MS));
    expect(checkoutExpiresAt(deadline(3 * 60 * MINUTE), NOW)).toEqual(after(3 * 60 * MINUTE));
    expect(checkoutExpiresAt(deadline(5 * MINUTE), NOW)).toEqual(after(CHECKOUT_MIN_LIFETIME_MS));
  });

  it('hands the same Checkout out again while it has more than half an hour left', () => {
    const [share] = asked();
    expect(checkoutReusable(share!, NOW)).toBe(false);
    const reserved = reservedContribution(share!, NOW);
    expect(reserved.payAttempts).toBe(1);
    const opened = openedContribution(reserved, { id: 'cs_1', expiresAt: after(DAY) }, NOW);
    expect(opened).toMatchObject({ checkoutSessionId: 'cs_1', checkoutExpiresAt: after(DAY) });
    expect(checkoutReusable(opened, after(DAY - 31 * MINUTE))).toBe(true);
    expect(checkoutReusable(opened, after(DAY - 30 * MINUTE))).toBe(false);
  });

  it('is paid once, then settled with what Stripe kept; a share no longer asked for cancels', () => {
    const [share] = asked();
    const paid = paidContribution(share!, 'pi_1', after(MINUTE));
    expect(paid).toMatchObject({
      status: 'paid',
      paymentIntentId: 'pi_1',
      paidAt: after(MINUTE),
      updatedAt: after(MINUTE),
    });
    expect(() => paidContribution(paid, 'pi_2', NOW)).toThrow(/is paid: it can't be paid/);
    expect(settledContribution(paid, 'ch_1', 320, after(2 * MINUTE))).toMatchObject({
      chargeId: 'ch_1',
      feeCents: 320,
      updatedAt: after(2 * MINUTE),
    });
    expect(cancelledContribution(share!, NOW)).toMatchObject({
      status: 'cancelled',
      cancelledAt: NOW,
    });
    expect(() => cancelledContribution(paid, NOW)).toThrow(/is paid: it can't cancel/);
  });

  it('is all paid once every share is', () => {
    const [ada, linus] = asked();
    expect(allPaid([])).toBe(true);
    expect(allPaid([paidContribution(ada!, 'pi_1', NOW), linus!])).toBe(false);
    expect(
      allPaid([paidContribution(ada!, 'pi_1', NOW), paidContribution(linus!, 'pi_2', NOW)]),
    ).toBe(true);
  });
});

describe('reminders', () => {
  const funding = fundingCost(approved(), NOW);
  const [share] = asked();
  const due = (contribution: Contribution, cost: Cost, day: string, at: Date) =>
    reminderDue(contribution, cost, day, '2026-12-10', at);

  it('come once a day, from the day after Troupe asked, until the deadline', () => {
    expect(due(share!, funding, '2026-12-10', after(MINUTE))).toBe(false);
    expect(due(share!, funding, '2026-12-11', after(DAY))).toBe(true);
    const reminded = remindedContribution(share!, '2026-12-11', after(DAY));
    expect(reminded).toMatchObject({ remindedOn: '2026-12-11', updatedAt: after(DAY) });
    expect(due(reminded, funding, '2026-12-11', after(DAY + MINUTE))).toBe(false);
    expect(due(reminded, funding, '2026-12-12', after(2 * DAY))).toBe(true);
    expect(due(reminded, funding, '2026-12-24', after(14 * DAY))).toBe(false);
  });

  it('stop once the share is paid or its cost no longer collects', () => {
    expect(due(paidContribution(share!, 'pi_1', NOW), funding, '2026-12-11', after(DAY))).toBe(
      false,
    );
    expect(due(share!, approved(), '2026-12-11', after(DAY))).toBe(false);
  });
});

describe('releasing or refunding a paid share (#44)', () => {
  const [share, other] = asked();
  const paid = paidContribution(share!, 'pi_1', after(MINUTE));
  const settledShare = settledContribution(paid, 'ch_1', 320, after(2 * MINUTE));

  it('is ready to release once Troupe read what Stripe kept of its payment', () => {
    expect(settled(share!)).toBe(false);
    expect(settled(paid)).toBe(false);
    expect(settled(settledShare)).toBe(true);
  });

  it('goes to the buyer once, by its transfer, or by none when nothing was left to send', () => {
    const released = releasedContribution(settledShare, 'tr_1', after(DAY));
    expect(released).toEqual({
      ...settledShare,
      transferId: 'tr_1',
      releasedAt: after(DAY),
      updatedAt: after(DAY),
    });
    expect(releasedContribution(settledShare, null, after(DAY)).transferId).toBeNull();
    expect(() => releasedContribution(released, 'tr_2', after(DAY))).toThrow(/can't be released/);
    expect(() => releasedContribution(share!, 'tr_1', after(DAY))).toThrow(/can't be released/);
  });

  it('is given back once, unless it went to the buyer already', () => {
    const refunded = refundedContribution(settledShare, 're_1', after(DAY));
    expect(refunded).toEqual({
      ...settledShare,
      status: 'refunded',
      refundId: 're_1',
      refundedAt: after(DAY),
      updatedAt: after(DAY),
    });
    // A disputed payment is left to the member's bank: nothing is refunded by Troupe.
    expect(refundedContribution(settledShare, null, after(DAY)).refundId).toBeNull();
    expect(() => refundedContribution(refunded, 're_2', after(DAY))).toThrow(/can't be refunded/);
    const released = releasedContribution(settledShare, 'tr_1', after(DAY));
    expect(() => refundedContribution(released, 're_1', after(DAY))).toThrow(/can't be refunded/);
    expect(() => refundedContribution(other!, 're_1', after(DAY))).toThrow(/can't be refunded/);
  });

  it('leaves nothing to give back once no share is still paid', () => {
    const refunded = refundedContribution(settledShare, 're_1', after(DAY));
    const cancelled = cancelledContribution(other!, NOW);
    expect(allRefunded([])).toBe(true);
    expect(allRefunded([refunded, cancelled])).toBe(true);
    expect(allRefunded([settledShare, cancelled])).toBe(false);
  });
});
