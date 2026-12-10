import type { ErrorReporter } from '../ports/error-reporter.js';
import { type QueueSpec, UnrecoverableJobError } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Telemetry } from '../ports/telemetry.js';
import { logJobFailure } from './job-failures.js';

/** What watches a queue's jobs: its log, its traces and metrics, and its error tracker (#59). */
export interface JobObservers {
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly errors: ErrorReporter;
}

export interface JobAttempt {
  readonly id: string;
  readonly name: string;
  /** 1 on the first attempt. */
  readonly attempt: number;
}

/**
 * Where a job enqueued in Postgres carries the `traceparent` of the work that enqueued it. The
 * queue takes it out of the payload before the handler sees it.
 */
export const TRACE_PARENT_KEY = '__traceparent';

/** A payload as stored, split into the handler's payload and the trace it continues. */
export function splitTraceParent(stored: unknown): {
  readonly payload: unknown;
  readonly traceParent: string | null;
} {
  if (typeof stored !== 'object' || stored === null || !(TRACE_PARENT_KEY in stored)) {
    return { payload: stored, traceParent: null };
  }
  const { [TRACE_PARENT_KEY]: traceParent, ...payload } = stored as Record<string, unknown>;
  return { payload, traceParent: typeof traceParent === 'string' ? traceParent : null };
}

/**
 * Runs one attempt of a job in its own span, continuing the trace of the request (or event) that
 * enqueued it (#59), then counts it by outcome and times it. A failure is logged; once the job
 * has failed for good it is also reported, from inside its span so the report names the trace.
 * The error is thrown on, for the queue to record.
 */
export async function observeAttempt(
  observers: JobObservers,
  spec: QueueSpec,
  attempt: JobAttempt,
  traceParent: string | null,
  run: () => Promise<void>,
): Promise<void> {
  const { telemetry } = observers;
  const queue = { queue: spec.name };
  const started = performance.now();
  let outcome: 'completed' | 'retried' | 'failed' = 'completed';
  try {
    await telemetry.span(
      `job ${spec.name}`,
      {
        kind: 'consumer',
        parent: traceParent,
        attributes: { 'troupe.job.queue': spec.name, 'troupe.job.attempt': attempt.attempt },
      },
      async () => {
        try {
          await run();
        } catch (error) {
          const final = error instanceof UnrecoverableJobError || attempt.attempt >= spec.attempts;
          outcome = final ? 'failed' : 'retried';
          logJobFailure(observers.logger, attempt, error, final);
          if (final)
            observers.errors.report(error, { source: 'job', where: spec.name, id: attempt.id });
          throw error;
        }
      },
    );
  } finally {
    telemetry.count('troupe.jobs.runs', 1, { ...queue, outcome });
    telemetry.record('troupe.jobs.duration', (performance.now() - started) / 1_000, queue);
  }
}
