import { z } from 'zod';
import { LEDGER_FEE_QUEUE } from '../services/ledger.js';
import { defineJob } from './definition.js';

/**
 * Reads a payment's fee once Stripe has settled it (`LedgerService.recordFee`), which can take a
 * while after the payment succeeds. It fails while Stripe hasn't, so it looks again a minute
 * later, then two, doubling for ten attempts in all, about eight and a half hours. A fee still
 * unread after a day is a mismatch the next reconciliation reports.
 */
export const recordFeeJob = defineJob({
  name: LEDGER_FEE_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  payload: z.object({ chargeId: z.string().regex(/^(ch|py)_[A-Za-z0-9_]+$/) }),
  run: async ({ chargeId }, _job, { ledger }) => {
    await ledger.recordFee(chargeId);
  },
});

/**
 * Every day, at 04:23 UTC: compares Stripe's payments of the last three days with the ledger
 * (`ReconciliationService.sweep`). A run that fails is simply replaced by the next one, whose
 * window covers the same days.
 */
export const reconcileLedgerJob = defineJob({
  name: 'ledger.reconcile',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 900,
  cron: '23 4 * * *',
  payload: z.object({}),
  run: async (_payload, _job, { reconciliations }) => {
    await reconciliations.sweep();
  },
});
