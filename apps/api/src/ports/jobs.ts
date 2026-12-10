import type { FailedJobs } from '../domain/system-status.js';

/** A job's payload: JSON data, normally ids. Never secrets, never whole records. */
export type JobPayload = Readonly<Record<string, unknown>>;

/** How a queue retries and times out. Every job name is its own queue. */
export interface QueueSpec {
  /** For example `email.send`: letters, digits, `.`, `-` and `_`. */
  readonly name: string;
  /** Attempts in total, including the first. */
  readonly attempts: number;
  /** Pause before the first retry. It doubles with every later retry. */
  readonly retryDelaySeconds: number;
  /** How long one attempt may run before it counts as failed. */
  readonly timeoutSeconds: number;
  /**
   * How many jobs a worker claims at once. Default 1. While claims come back full, it claims
   * again at once instead of waiting for its next poll, so a backlog drains at the speed of the
   * handler (#113). A batch's jobs run one after another and must all finish within
   * `timeoutSeconds`, so slow jobs keep 1. The memory queue ignores it.
   */
  readonly batchSize?: number;
}

export interface EnqueueOptions {
  /**
   * Makes the job unique within its queue, for example `brief:<projectId>:2026-02-01`. Enqueuing
   * a key that is already queued, running or recently finished does nothing and returns null.
   * pg-boss remembers a key until it deletes the finished job (after 7 days).
   */
  readonly key?: string;
  /** Not before this time. */
  readonly startAfter?: Date;
  /**
   * The W3C `traceparent` the job's span continues (#59), such as that of the request whose event
   * it delivers. By default the current span's; null starts a trace of its own.
   */
  readonly traceParent?: string | null;
}

/** What a handler knows about the job it runs. */
export interface JobContext {
  readonly id: string;
  readonly name: string;
  /** 1 on the first attempt. */
  readonly attempt: number;
  /** Aborted when the attempt runs out of time or the worker stops. */
  readonly signal: AbortSignal;
}

/**
 * Runs one job. It must be safe to run twice: an attempt can do its work and then fail to report
 * success (a crash, a timeout), and the job runs again. Throwing fails the attempt, which is
 * retried with backoff until the queue's attempts run out. Throw `UnrecoverableJobError` when no
 * retry can help.
 */
export type JobHandler = (payload: unknown, job: JobContext) => Promise<void>;

/** The job cannot succeed however often it runs, for example because its payload is malformed. */
export class UnrecoverableJobError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'UnrecoverableJobError';
  }
}

/**
 * Background jobs. Services enqueue them; the worker process runs the handlers. The pg-boss
 * version keeps jobs in Postgres, so they survive restarts and run on whichever worker is free.
 * The memory version runs them in this process, when drained (tests) or on a timer (development).
 */
export interface JobQueue {
  /** Returns the new job's id, or null when `options.key` is already taken. */
  enqueue(name: string, payload: JobPayload, options?: EnqueueOptions): Promise<string | null>;
  /** Enqueues `name` on a cron schedule, in UTC. Scheduling the same name again replaces it. */
  schedule(name: string, cron: string, payload?: JobPayload): Promise<void>;
  /** Runs `handler` for the jobs of `name` in this process. */
  work(name: string, handler: JobHandler): Promise<void>;
}

/** What an operator needs from the queue (#59): the jobs that failed, and running one again. */
export interface JobFailures {
  /** The jobs that failed for good at `since` or later: how many, by queue, and the latest `limit`. */
  failures(since: Date, limit: number): Promise<FailedJobs>;
  /**
   * Runs a job that failed for good once more, as soon as a worker is free. Returns false when no
   * failed job has the id: it never existed, it didn't fail, or it was deleted after 7 days.
   */
  retry(id: string): Promise<boolean>;
}
