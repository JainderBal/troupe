import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Campaign, PLEDGE_STATUSES, type Pledge } from './campaigns.js';
import {
  cancelledCampaign,
  cardReleasable,
  chargeFailureOf,
  chargingPledge,
  closeDue,
  closedCampaign,
  droppedPledge,
  failedPledge,
  fundedCampaign,
  PAY_WINDOW_MS,
  payableUntil,
  payCheckoutExpiresAt,
  payingPledge,
  paidPledge,
  projectCancelledCampaign,
  refundableCents,
  refundDue,
  refundedPledge,
  refundReason,
  refundsOwedOf,
  releasedPledge,
  settledCampaign,
  settleDue,
} from './collection.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const deadline = new Date('2027-01-09T18:00:00.000Z');
const after = (ms: number) => new Date(deadline.getTime() + ms);
const collectUntil = after(PAY_WINDOW_MS);
const ada = '00000000-0000-7000-8000-000000000001';

function campaign(changes: Partial<Campaign> = {}): Campaign {
  return {
    id: '00000000-0000-7000-8000-0000000000c1',
    projectId: '00000000-0000-7000-8000-0000000000d1',
    status: 'live',
    goalCents: 10_000,
    deadline,
    sourceKey: 'backing',
    currency: 'usd',
    launchedAt: after(-30 * DAY),
    launchedBy: ada,
    collectUntil: null,
    endedAt: null,
    endedBy: null,
    settledAt: null,
    rewards: [],
    version: 2,
    createdBy: ada,
    createdAt: after(-31 * DAY),
    updatedAt: after(-30 * DAY),
    ...changes,
  };
}

const collecting = campaign({ status: 'collecting', collectUntil, version: 3 });

function pledge(changes: Partial<Pledge> = {}): Pledge {
  return {
    id: '00000000-0000-7000-8000-0000000000e1',
    campaignId: '00000000-0000-7000-8000-0000000000c1',
    rewardId: null,
    amountCents: 2_500,
    email: 'backer@example.com',
    refCode: null,
    status: 'active',
    stripeCustomerId: 'cus_test1',
    checkoutSessionId: 'cs_test1',
    checkoutExpiresAt: after(-20 * DAY),
    setupIntentId: 'seti_test1',
    paymentMethodId: 'pm_test1',
    linkTokenHash: 'a'.repeat(64),
    createdAt: after(-20 * DAY),
    updatedAt: after(-20 * DAY),
    activatedAt: after(-20 * DAY),
    cancelledAt: null,
    paymentIntentId: null,
    paidAt: null,
    chargeFailure: null,
    payCheckoutSessionId: null,
    payCheckoutExpiresAt: null,
    payAttempts: 0,
    refundId: null,
    refundedCents: null,
    endedAt: null,
    ...changes,
  };
}

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  throw new Error('Expected an error.');
}

describe('closing a campaign at its deadline', () => {
  it('is due once its deadline has come, for a live campaign only', () => {
    expect(closeDue(campaign(), after(-1))).toBe(false);
    expect(closeDue(campaign(), deadline)).toBe(true);
    expect(closeDue(campaign(), after(DAY))).toBe(true);
    expect(closeDue(collecting, after(DAY))).toBe(false);
    expect(closeDue(campaign({ status: 'draft' }), after(DAY))).toBe(false);
  });

  it('fails under its goal, with nothing to collect', () => {
    expect(closedCampaign(campaign(), 9_999, deadline)).toEqual(
      campaign({ status: 'failed', endedAt: deadline, version: 3, updatedAt: deadline }),
    );
  });

  it('collects at or over its goal, for a week after the deadline', () => {
    const at = after(5 * 60_000);
    for (const pledged of [10_000, 25_000]) {
      expect(closedCampaign(campaign(), pledged, at)).toEqual(
        campaign({ status: 'collecting', collectUntil, version: 3, updatedAt: at }),
      );
    }
  });

  it('closes only a live campaign, and only once its deadline has come', () => {
    expect(code(() => closedCampaign(campaign(), 0, after(-1)))).toBe('deadline_not_reached');
    expect(code(() => closedCampaign(collecting, 0, after(DAY)))).toBe('campaign_not_live');
    expect(code(() => closedCampaign(campaign({ status: 'draft' }), 0, after(DAY)))).toBe(
      'campaign_not_live',
    );
  });
});

describe('funding and settling a campaign', () => {
  const at = after(2 * DAY);

  it('is funded as soon as what it collected reaches the goal', () => {
    expect(fundedCampaign(collecting, 9_999, at)).toBeNull();
    expect(fundedCampaign(collecting, 10_000, at)).toEqual({
      ...collecting,
      status: 'funded',
      endedAt: at,
      version: 4,
      updatedAt: at,
    });
    const funded = fundedCampaign(collecting, 10_000, at)!;
    expect(fundedCampaign(funded, 20_000, at)).toBeNull();
  });

  it('is due to settle once the week is over, until settled', () => {
    const funded = { ...collecting, status: 'funded' as const, endedAt: at };
    expect(settleDue(collecting, after(PAY_WINDOW_MS - 1))).toBe(false);
    expect(settleDue(collecting, collectUntil)).toBe(true);
    expect(settleDue(funded, collectUntil)).toBe(true);
    expect(settleDue({ ...funded, settledAt: collectUntil }, after(8 * DAY))).toBe(false);
    expect(settleDue({ ...collecting, status: 'failed' }, after(8 * DAY))).toBe(false);
    expect(settleDue(campaign(), after(8 * DAY))).toBe(false);
  });

  it('settles as funded when it collected its goal, and as failed when it did not', () => {
    expect(settledCampaign(collecting, 10_000, collectUntil)).toEqual({
      ...collecting,
      status: 'funded',
      endedAt: collectUntil,
      settledAt: collectUntil,
      version: 4,
      updatedAt: collectUntil,
    });
    expect(settledCampaign(collecting, 9_999, collectUntil)).toEqual({
      ...collecting,
      status: 'failed',
      endedAt: collectUntil,
      settledAt: collectUntil,
      version: 4,
      updatedAt: collectUntil,
    });
  });

  it('keeps a funded campaign funded, as of when it was', () => {
    const funded = fundedCampaign(collecting, 10_000, at)!;
    expect(settledCampaign(funded, 10_000, collectUntil)).toEqual({
      ...funded,
      settledAt: collectUntil,
      version: 5,
      updatedAt: collectUntil,
    });
  });

  it('settles nothing that is not due', () => {
    expect(code(() => settledCampaign(collecting, 0, after(DAY)))).toBe('campaign_not_settling');
    expect(code(() => settledCampaign(campaign(), 0, collectUntil))).toBe('campaign_not_settling');
  });
});

describe('cancelling a campaign', () => {
  it('cancels a live campaign before its deadline, saying which owner did', () => {
    const at = after(-DAY);
    expect(cancelledCampaign(campaign(), ada, at)).toEqual(
      campaign({ status: 'cancelled', endedAt: at, endedBy: ada, version: 3, updatedAt: at }),
    );
  });

  it('cancels nothing once its deadline has come, or that is not live', () => {
    expect(code(() => cancelledCampaign(campaign(), ada, deadline))).toBe('campaign_not_live');
    expect(code(() => cancelledCampaign(collecting, ada, after(-DAY)))).toBe('campaign_not_live');
    expect(code(() => cancelledCampaign(campaign({ status: 'draft' }), ada, after(-DAY)))).toBe(
      'campaign_not_live',
    );
  });
});

describe('cancelling a campaign with its project (#99)', () => {
  const at = after(40 * DAY);
  const funded = { ...collecting, status: 'funded' as const, endedAt: after(DAY) };

  it('cancels a campaign that collected, saying who approved last, or nobody for the rule', () => {
    expect(projectCancelledCampaign(funded, ada, at)).toEqual({
      ...funded,
      status: 'cancelled',
      endedAt: at,
      endedBy: ada,
      version: 4,
      updatedAt: at,
    });
    expect(projectCancelledCampaign(collecting, null, at)).toMatchObject({
      status: 'cancelled',
      endedBy: null,
      collectUntil,
    });
  });

  it('unsettles it, so that it settles again as cancelled, whatever it settled as before', () => {
    const settled = { ...funded, settledAt: collectUntil };
    const cancelled = projectCancelledCampaign(settled, null, at);
    expect(cancelled).toMatchObject({ status: 'cancelled', settledAt: null });
    expect(settleDue(cancelled, at)).toBe(true);
  });

  it('cancels nothing that did not collect', () => {
    for (const status of ['draft', 'live', 'failed', 'cancelled'] as const) {
      expect(code(() => projectCancelledCampaign(campaign({ status }), ada, at))).toBe(
        'campaign_not_collected',
      );
    }
  });

  it('settles at once, as cancelled, and refunds every paid pledge', () => {
    const cancelled = projectCancelledCampaign(funded, ada, at);
    expect(settleDue(cancelled, at)).toBe(true);
    expect(settledCampaign(cancelled, 10_000, at)).toMatchObject({
      status: 'cancelled',
      settledAt: at,
      endedBy: ada,
    });
    expect(settleDue({ ...cancelled, settledAt: at }, at)).toBe(false);
    // A live campaign an owner cancelled never collected: nothing to settle.
    expect(settleDue(cancelledCampaign(campaign(), ada, after(-DAY)), at)).toBe(false);
    expect(refundDue(pledge({ status: 'paid' }), cancelled)).toBe(true);
    expect(refundDue(pledge({ status: 'payment_failed' }), cancelled)).toBe(false);
  });

  it('says why a backer is refunded', () => {
    expect(refundReason({ ...collecting, status: 'failed' })).toBe('not_collected');
    expect(refundReason(projectCancelledCampaign(funded, ada, at))).toBe('cancelled');
    expect(refundReason(projectCancelledCampaign(funded, null, at))).toBe('not_shipped');
  });

  it('opens no Checkout to pay a pledge once the project is cancelled', () => {
    const cancelled = projectCancelledCampaign(collecting, ada, after(DAY));
    expect(
      code(() => payCheckoutExpiresAt(pledge({ status: 'payment_failed' }), cancelled, after(DAY))),
    ).toBe('pledge_not_payable');
  });
});

describe('the refunds a project owes (#99)', () => {
  const settled = { amountCents: 2_500, refundedCents: 0, grossCents: 2_500, feeCents: 103 };

  it("adds up what each refund gives back, by currency, or what was paid while the fee isn't known", () => {
    expect(
      refundsOwedOf([
        { currency: 'usd', amountCents: 2_500, payment: settled },
        { currency: 'eur', amountCents: 1_000, payment: null },
        { currency: 'usd', amountCents: 1_000, payment: null },
        // Given back in full already: nothing owed.
        { currency: 'usd', amountCents: 2_500, payment: { ...settled, refundedCents: 2_397 } },
      ]),
    ).toEqual([
      { currency: 'eur', cents: 1_000, backers: 1 },
      { currency: 'usd', cents: 3_397, backers: 2 },
    ]);
    expect(refundsOwedOf([])).toEqual([]);
  });
});

describe('paying a failed charge', () => {
  const failed = pledge({ status: 'payment_failed' });
  const at = after(DAY);

  it('is open until a week after the deadline, while the campaign collects or is funded', () => {
    expect(payableUntil(failed, collecting, at)).toEqual(collectUntil);
    expect(payableUntil(failed, { ...collecting, status: 'funded' }, at)).toEqual(collectUntil);
    expect(payableUntil(failed, collecting, collectUntil)).toBeNull();
    expect(payableUntil(failed, { ...collecting, settledAt: at }, at)).toBeNull();
    expect(payableUntil(failed, { ...collecting, status: 'failed' }, at)).toBeNull();
    expect(payableUntil(failed, campaign(), at)).toBeNull();
    for (const status of PLEDGE_STATUSES.filter((one) => one !== 'payment_failed')) {
      expect(payableUntil(pledge({ status }), collecting, at)).toBeNull();
    }
  });

  it("opens a Checkout for a day, or until the week's end if that comes first", () => {
    expect(payCheckoutExpiresAt(failed, collecting, at)).toEqual(new Date(at.getTime() + DAY));
    const late = new Date(collectUntil.getTime() - 3 * HOUR);
    expect(payCheckoutExpiresAt(failed, collecting, late)).toEqual(collectUntil);
    expect(
      payCheckoutExpiresAt(failed, collecting, new Date(collectUntil.getTime() - HOUR)),
    ).toEqual(collectUntil);
  });

  it('opens none for a pledge with nothing to pay, or with less than an hour left', () => {
    expect(code(() => payCheckoutExpiresAt(pledge({ status: 'paid' }), collecting, at))).toBe(
      'pledge_paid',
    );
    for (const status of ['active', 'charging', 'dropped', 'released', 'refunded'] as const) {
      expect(code(() => payCheckoutExpiresAt(pledge({ status }), collecting, at))).toBe(
        'pledge_not_payable',
      );
    }
    const closing = new Date(collectUntil.getTime() - HOUR + 1);
    expect(code(() => payCheckoutExpiresAt(failed, collecting, closing))).toBe(
      'payment_window_closed',
    );
    expect(code(() => payCheckoutExpiresAt(failed, { ...collecting, status: 'failed' }, at))).toBe(
      'payment_window_closed',
    );
  });
});

describe('refunding a paid pledge', () => {
  it("gives back what was paid, less Stripe's fee and what went back already", () => {
    const paid = { amountCents: 2_500, refundedCents: 0, grossCents: 2_500, feeCents: 103 };
    expect(refundableCents(paid)).toBe(2_397);
    expect(refundableCents({ ...paid, refundedCents: 397 })).toBe(2_000);
    expect(refundableCents({ ...paid, refundedCents: 2_397 })).toBe(0);
    expect(refundableCents({ ...paid, refundedCents: 2_500 })).toBe(0);
  });

  it("takes the fee's share at the payment's own rate when Stripe settled it in another currency", () => {
    // 25.00 USD settled as 23.00 EUR, with a 0.90 EUR fee: 0.98 USD of it.
    expect(
      refundableCents({ amountCents: 2_500, refundedCents: 0, grossCents: 2_300, feeCents: 90 }),
    ).toBe(2_402);
    expect(
      refundableCents({ amountCents: 2_500, refundedCents: 0, grossCents: 0, feeCents: 0 }),
    ).toBe(2_500);
  });

  it('never gives back more than was paid, nor less than nothing', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.nat({ max: 100_000 }),
        fc.nat({ max: 1_000_000 }),
        (amountCents, grossCents, feeCents, refundedCents) => {
          const refund = refundableCents({ amountCents, refundedCents, grossCents, feeCents });
          expect(refund).toBeGreaterThanOrEqual(0);
          expect(refund).toBeLessThanOrEqual(Math.max(0, amountCents - refundedCents));
        },
      ),
    );
  });

  it('is due for a paid pledge of a campaign that failed after collecting', () => {
    const failed = { ...collecting, status: 'failed' as const };
    expect(refundDue(pledge({ status: 'paid' }), failed)).toBe(true);
    expect(refundDue(pledge({ status: 'refunded' }), failed)).toBe(false);
    expect(refundDue(pledge({ status: 'paid' }), collecting)).toBe(false);
    expect(refundDue(pledge({ status: 'paid' }), { ...failed, collectUntil: null })).toBe(false);
  });
});

describe("Stripe's code for a failed charge", () => {
  it.each([
    ['card_declined', 'card_declined'],
    ['authentication_required', 'authentication_required'],
    [null, 'card_error'],
    [undefined, 'card_error'],
    ['', 'card_error'],
    ['Card Declined', 'card_error'],
    ['a'.repeat(65), 'card_error'],
  ])('%s is kept as %s', (given, kept) => {
    expect(chargeFailureOf(given)).toBe(kept);
  });
});

describe('releasing cards', () => {
  it.each(
    PLEDGE_STATUSES.map((status) => [
      status,
      ['cancelled', 'released', 'dropped', 'paid', 'refunded'].includes(status),
    ]),
  )('a %s pledge with a card: %s', (status, releasable) => {
    expect(cardReleasable(pledge({ status }))).toBe(releasable);
    expect(cardReleasable(pledge({ status, paymentMethodId: null }))).toBe(false);
  });
});

describe('a pledge as its campaign collects', () => {
  const at = after(HOUR);

  it('is released without a charge, keeping the card a late Checkout saved', () => {
    expect(releasedPledge(pledge(), at)).toEqual(
      pledge({ status: 'released', endedAt: at, updatedAt: at }),
    );
    const pending = pledge({ status: 'pending', setupIntentId: null, paymentMethodId: null });
    expect(
      releasedPledge(pending, at, { setupIntentId: 'seti_test2', paymentMethodId: 'pm_test2' }),
    ).toEqual({
      ...pending,
      status: 'released',
      setupIntentId: 'seti_test2',
      paymentMethodId: 'pm_test2',
      endedAt: at,
      updatedAt: at,
    });
  });

  it('is charged, then paid, or failed with a new link and then paid or dropped', () => {
    const charging = chargingPledge(pledge(), 'pi_test1', at);
    expect(charging).toEqual(
      pledge({ status: 'charging', paymentIntentId: 'pi_test1', updatedAt: at }),
    );
    expect(paidPledge(charging, 'pi_test1', at)).toEqual({
      ...charging,
      status: 'paid',
      paidAt: at,
    });

    const failed = failedPledge(charging, 'Declined!', 'b'.repeat(64), at);
    expect(failed).toEqual({
      ...charging,
      status: 'payment_failed',
      chargeFailure: 'card_error',
      linkTokenHash: 'b'.repeat(64),
    });
    const later = after(2 * DAY);
    expect(paidPledge(failed, 'pi_test2', later)).toEqual({
      ...failed,
      status: 'paid',
      paymentIntentId: 'pi_test2',
      paidAt: later,
      updatedAt: later,
    });
    expect(droppedPledge(failed, later)).toEqual({
      ...failed,
      status: 'dropped',
      endedAt: later,
      updatedAt: later,
    });
  });

  it('keeps the Checkout its backer pays through', () => {
    const failed = pledge({ status: 'payment_failed', paymentIntentId: 'pi_test1' });
    expect(payingPledge(failed, { id: 'cs_test_pay', expiresAt: after(2 * DAY) }, at)).toEqual({
      ...failed,
      payCheckoutSessionId: 'cs_test_pay',
      payCheckoutExpiresAt: after(2 * DAY),
      updatedAt: at,
    });
  });

  it('is refunded, by a refund or by none for nothing', () => {
    const paid = pledge({ status: 'paid', paymentIntentId: 'pi_test1', paidAt: at });
    const later = after(8 * DAY);
    expect(refundedPledge(paid, { id: 're_test1', amountCents: 2_397 }, later)).toEqual({
      ...paid,
      status: 'refunded',
      refundId: 're_test1',
      refundedCents: 2_397,
      endedAt: later,
      updatedAt: later,
    });
    expect(refundedPledge(paid, { id: null, amountCents: 0 }, later)).toMatchObject({
      status: 'refunded',
      refundId: null,
      refundedCents: 0,
    });
  });

  it('refuses a change its status does not allow', () => {
    expect(() => chargingPledge(pledge({ status: 'cancelled' }), 'pi_test1', at)).toThrow(
      'is cancelled',
    );
    expect(() => droppedPledge(pledge({ status: 'paid' }), at)).toThrow("can't drop");
    expect(() => refundedPledge(pledge(), { id: null, amountCents: 0 }, at)).toThrow();
    expect(() => releasedPledge(pledge({ status: 'paid' }), at)).toThrow();
  });

  it('lets a charging pledge go once its project is cancelled, and keeps its payment (#99)', () => {
    const charging = pledge({ status: 'charging', paymentIntentId: 'pi_test1' });
    const later = after(DAY);
    expect(releasedPledge(charging, later)).toMatchObject({
      status: 'released',
      paymentIntentId: 'pi_test1',
      paidAt: null,
      endedAt: later,
      updatedAt: later,
    });
  });
});
