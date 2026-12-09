import { z } from 'zod';
import { WRITE_BRIEF_QUEUE } from '../services/briefs.js';
import { defineJob } from './definition.js';

/**
 * Every quarter of an hour: enqueues the daily brief of each project whose morning has come
 * (`BriefService.sweep`). A run that fails is simply replaced by the next one.
 */
export const sweepBriefsJob = defineJob({
  name: 'brief.sweep',
  attempts: 1,
  retryDelaySeconds: 60,
  timeoutSeconds: 120,
  cron: '*/15 * * * *',
  payload: z.object({}),
  run: async (_payload, _job, { briefs }) => {
    await briefs.sweep();
  },
});

/**
 * Writes one brief and posts it (`BriefService.write`). A writer that gives up leaves the summary
 * to the template, so a retry means Troupe itself failed; the time allowed covers a model call
 * that is retried once.
 */
export const writeBriefJob = defineJob({
  name: WRITE_BRIEF_QUEUE,
  attempts: 3,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  payload: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('daily'), projectId: z.uuid(), day: z.iso.date() }),
    z.object({
      kind: z.literal('on_demand'),
      projectId: z.uuid(),
      briefId: z.uuid(),
      requestedBy: z.uuid(),
    }),
  ]),
  run: async (payload, job, { briefs }) => {
    await briefs.write(payload, job.signal);
  },
});
