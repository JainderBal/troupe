import type { z } from 'zod';
import {
  type JobContext,
  type JobQueue,
  type QueueSpec,
  UnrecoverableJobError,
} from '../ports/jobs.js';
import type { JobServices } from './services.js';

/** One kind of background job: its queue settings, payload, optional schedule and handler. */
export interface JobDefinition<P> extends QueueSpec {
  /** Checked before `run`. A payload that fails the check fails the job without retries. */
  readonly payload: z.ZodType<P>;
  /** A cron expression in UTC. The worker enqueues the job on it, with an empty payload. */
  readonly cron?: string;
  /** Calls services only, and must be safe to run twice (see `JobHandler`). */
  readonly run: (payload: P, job: JobContext, services: JobServices) => Promise<void>;
}

/** A job definition with its payload type hidden, ready to register. */
export interface DefinedJob extends QueueSpec {
  readonly cron?: string;
  /** Checks the payload, then runs the job. */
  readonly handle: (payload: unknown, job: JobContext, services: JobServices) => Promise<void>;
}

export function defineJob<P>(definition: JobDefinition<P>): DefinedJob {
  const { payload: schema, run, ...rest } = definition;
  return {
    ...rest,
    handle: async (payload, job, services) => {
      await run(decodePayload(rest.name, schema, payload), job, services);
    },
  };
}

/** Lets `queue` run every job in this process, and schedules those with a cron expression. */
export async function registerJobs(
  queue: JobQueue,
  jobs: readonly DefinedJob[],
  services: JobServices,
): Promise<void> {
  for (const job of jobs) {
    await queue.work(job.name, (payload, context) => job.handle(payload, context, services));
    if (job.cron !== undefined) await queue.schedule(job.name, job.cron);
  }
}

/** The error names the fields and what is wrong with them, never their values. */
function decodePayload<P>(name: string, schema: z.ZodType<P>, payload: unknown): P {
  const parsed = schema.safeParse(payload);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(payload)'}: ${issue.message}`)
    .join('; ');
  throw new UnrecoverableJobError(`Job ${name} has a malformed payload: ${problems}`);
}
