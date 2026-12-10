import { z } from 'zod';
import { ALERT_IDS } from '../domain/system-status.js';
import { OPS_ALERT_QUEUE } from '../services/operator.js';
import { defineJob } from './definition.js';

/**
 * Every five minutes: records where things stand as gauges and logs each alert that fires; with
 * `OPS_EMAIL`, each alert is emailed once a day (`OperatorService.watch`, #59). A run that fails is
 * replaced by the next one.
 */
export const watchJob = defineJob({
  name: 'ops.watch',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  cron: '*/5 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { operator }) => {
    await operator.watch();
  },
});

/** Emails one alert to `OPS_EMAIL`; the watch job queues it at most once a day per alert. */
export const alertJob = defineJob({
  name: OPS_ALERT_QUEUE,
  attempts: 3,
  retryDelaySeconds: 60,
  timeoutSeconds: 60,
  payload: z.object({ alert: z.enum(ALERT_IDS), detail: z.string().min(1).max(2_000) }),
  run: async ({ alert, detail }, _job, { operator }) => {
    await operator.sendAlert(alert, detail);
  },
});

/**
 * Every day at 05:07 UTC, after the ledger's reconciliation (04:23): the money check
 * (`OperatorService.moneyCheck`, #59), emailed to `OPS_EMAIL`. Not retried, so it never emails
 * twice: a check that fails is a failed job, which the watch reports, and `pnpm ops:retry-job`
 * runs it again, over the 24 hours before it runs.
 */
export const moneyCheckJob = defineJob({
  name: 'ops.money-check',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 900,
  cron: '7 5 * * *',
  payload: z.object({}),
  run: async (_payload, _job, { operator }) => {
    await operator.moneyCheck();
  },
});
