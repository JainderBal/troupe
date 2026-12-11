import { describe, expect, it, vi } from 'vitest';
import type { OfferService } from '../services/offers.js';
import { stubJobServices } from '../testing/jobs.js';
import { UnrecoverableJobError } from '../ports/jobs.js';
import { JOBS, queueSpecs } from './index.js';
import { refundSalesJob, syncOfferJob } from './offers.js';

const OFFER_ID = '00000000-0000-7000-8000-0000000000c1';
const PROJECT_ID = '00000000-0000-7000-8000-0000000000a1';

function context() {
  return { id: 'j1', name: syncOfferJob.name, attempt: 1, signal: AbortSignal.abort() };
}

describe('the offer job (#38)', () => {
  it('is registered, retried for a while as Stripe comes back', () => {
    expect(JOBS).toContain(syncOfferJob);
    expect(queueSpecs([syncOfferJob])).toEqual([
      {
        name: 'offer.sync',
        attempts: 10,
        retryDelaySeconds: 60,
        timeoutSeconds: 120,
        batchSize: 1,
      },
    ]);
  });

  it("brings an offer's product and price in Stripe in line with it", async () => {
    const sync = vi.fn(() => Promise.resolve());
    const services = stubJobServices({ offers: { sync } as unknown as OfferService });

    await syncOfferJob.handle({ offerId: OFFER_ID }, context(), services);

    expect(sync).toHaveBeenCalledWith(OFFER_ID);
  });

  it('gives up at once on a payload that names no offer', async () => {
    const services = stubJobServices();
    for (const payload of [{}, { offerId: 'course' }]) {
      await expect(syncOfferJob.handle(payload, context(), services)).rejects.toBeInstanceOf(
        UnrecoverableJobError,
      );
    }
  });
});

describe('the sales refund job (#144)', () => {
  const refundContext = () => ({ ...context(), name: refundSalesJob.name });

  it('is registered, retried for hours while the ledger waits for fees', () => {
    expect(JOBS).toContain(refundSalesJob);
    expect(queueSpecs([refundSalesJob])).toEqual([
      {
        name: 'sales.refund',
        attempts: 10,
        retryDelaySeconds: 60,
        timeoutSeconds: 300,
        batchSize: 1,
      },
    ]);
  });

  it("gives back a cancelled project's sales", async () => {
    const refundSales = vi.fn(() => Promise.resolve());
    const services = stubJobServices({ offers: { refundSales } as unknown as OfferService });

    await refundSalesJob.handle({ projectId: PROJECT_ID }, refundContext(), services);

    expect(refundSales).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('gives up at once on a payload that names no project', async () => {
    const services = stubJobServices();
    for (const payload of [{}, { projectId: 'night-market' }]) {
      await expect(
        refundSalesJob.handle(payload, refundContext(), services),
      ).rejects.toBeInstanceOf(UnrecoverableJobError);
    }
  });
});
