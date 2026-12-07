import type { QueueSpec } from '../ports/jobs.js';
import type { DefinedJob } from './definition.js';
import { purgeExpiredJob } from './maintenance.js';

/** Every job the worker runs. A new job is added here and nowhere else. */
export const JOBS: readonly DefinedJob[] = [purgeExpiredJob];

/** The queue of each job, for queue adapters, which create queues before handlers exist. */
export const JOB_SPECS: readonly QueueSpec[] = JOBS.map(
  ({ name, attempts, retryDelaySeconds, timeoutSeconds }) => ({
    name,
    attempts,
    retryDelaySeconds,
    timeoutSeconds,
  }),
);
