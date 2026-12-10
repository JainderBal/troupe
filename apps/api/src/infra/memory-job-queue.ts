import type { FailedJobs } from '../domain/system-status.js';
import type { Clock } from '../ports/clock.js';
import { NO_ERROR_REPORTER, type ErrorReporter } from '../ports/error-reporter.js';
import type { IdGenerator } from '../ports/ids.js';
import {
  type EnqueueOptions,
  type JobFailures,
  type JobHandler,
  type JobPayload,
  type JobQueue,
  type QueueSpec,
  UnrecoverableJobError,
} from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import { NO_TELEMETRY, type Telemetry } from '../ports/telemetry.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { type JobObservers, observeAttempt } from './job-runs.js';

export type MemoryJobState = 'created' | 'retry' | 'active' | 'completed' | 'failed';

export interface MemoryJob {
  readonly id: string;
  readonly name: string;
  readonly payload: JobPayload;
  readonly key: string | null;
  readonly state: MemoryJobState;
  readonly attempts: number;
  readonly runAfter: Date;
  readonly lastError: string | null;
  /** The `traceparent` of the work that enqueued it (#59), or null. */
  readonly traceParent: string | null;
  /** When it failed for good, while it is failed (#59). */
  readonly failedAt: Date | null;
}

type MutableJob = { -readonly [K in keyof MemoryJob]: MemoryJob[K] };

export interface DrainResult {
  readonly completed: number;
  readonly retried: number;
  readonly failed: number;
}

export interface MemoryJobQueueOptions {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly queues: readonly QueueSpec[];
  /** How often `start()` drains. Default 1 second. */
  readonly pollIntervalMs?: number;
  /** Jobs enqueued inside one of its units are added when the unit commits, and dropped if not. */
  readonly unitOfWork?: UnitOfWork;
  /** Traces each attempt and counts it (#59). None by default. */
  readonly telemetry?: Telemetry;
  /** Where a job that failed for good is reported (#59). Nowhere by default. */
  readonly errors?: ErrorReporter;
}

/**
 * Jobs in memory, run in the order they were enqueued. `drain()` runs every job that is due,
 * retries included, until none is left; tests call it, then check `jobs` and the clock decides
 * when a retry is due. `start()` drains on a timer instead, for development without a database.
 *
 * Schedules are recorded but never fire (there is no cron here); attempts have no time limit.
 *
 * Inside a unit of work, `enqueue` adds the job when the unit commits, as Postgres would. A key
 * used twice in one unit is only caught then: both calls return an id, and the second job is
 * dropped.
 */
export class MemoryJobQueue implements JobQueue, JobFailures {
  readonly #options: MemoryJobQueueOptions;
  readonly #observers: JobObservers;
  readonly #specs: ReadonlyMap<string, QueueSpec>;
  readonly #handlers = new Map<string, JobHandler>();
  readonly #jobs: MutableJob[] = [];
  readonly #schedules = new Map<string, { cron: string; payload: JobPayload }>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #draining: Promise<DrainResult> | undefined;

  constructor(options: MemoryJobQueueOptions) {
    this.#options = options;
    this.#observers = {
      logger: options.logger,
      telemetry: options.telemetry ?? NO_TELEMETRY,
      errors: options.errors ?? NO_ERROR_REPORTER,
    };
    this.#specs = new Map(options.queues.map((spec) => [spec.name, spec]));
  }

  enqueue(name: string, payload: JobPayload, options: EnqueueOptions = {}): Promise<string | null> {
    return now(() => {
      this.#spec(name);
      const key = options.key ?? null;
      if (this.#hasKey(name, key)) return null;
      const job: MutableJob = {
        id: this.#options.ids.next(),
        name,
        payload: structuredClone(payload),
        key,
        state: 'created',
        attempts: 0,
        runAfter: options.startAfter ?? this.#options.clock.now(),
        lastError: null,
        failedAt: null,
        traceParent:
          options.traceParent === undefined
            ? this.#observers.telemetry.traceParent()
            : options.traceParent,
      };
      const { unitOfWork } = this.#options;
      if (unitOfWork?.isActive()) {
        unitOfWork.afterCommit(() => {
          if (!this.#hasKey(name, key)) this.#jobs.push(job);
        });
      } else {
        this.#jobs.push(job);
      }
      return job.id;
    });
  }

  schedule(name: string, cron: string, payload: JobPayload = {}): Promise<void> {
    return now(() => {
      this.#spec(name);
      this.#schedules.set(name, { cron, payload: structuredClone(payload) });
    });
  }

  work(name: string, handler: JobHandler): Promise<void> {
    return now(() => {
      this.#spec(name);
      this.#handlers.set(name, handler);
    });
  }

  /** Every job and its state, oldest first. */
  get jobs(): readonly MemoryJob[] {
    return this.#jobs.map((job) => ({ ...job }));
  }

  get schedules(): ReadonlyMap<string, { readonly cron: string; readonly payload: JobPayload }> {
    return new Map(this.#schedules);
  }

  /** Runs due jobs that have a handler, one at a time, until none is due. */
  drain(): Promise<DrainResult> {
    this.#draining ??= this.#drainAll().finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  /** Drains on a timer until `stop()`. */
  start(): Promise<void> {
    this.#timer ??= setInterval(() => {
      this.drain().catch((error: unknown) => {
        this.#options.logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          'job queue drain failed',
        );
      });
    }, this.#options.pollIntervalMs ?? 1_000);
    this.#timer.unref();
    return Promise.resolve();
  }

  /** Stops the timer and waits for a drain in progress. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#draining;
  }

  async #drainAll(): Promise<DrainResult> {
    const result = { completed: 0, retried: 0, failed: 0 };
    for (;;) {
      const now = this.#options.clock.now().getTime();
      const due = this.#jobs.find(
        (job) =>
          (job.state === 'created' || job.state === 'retry') &&
          job.runAfter.getTime() <= now &&
          this.#handlers.has(job.name),
      );
      const handler = due && this.#handlers.get(due.name);
      if (!due || !handler) return result;
      result[await this.#run(due, handler)] += 1;
    }
  }

  async #run(job: MutableJob, handler: JobHandler): Promise<keyof DrainResult> {
    const spec = this.#spec(job.name);
    job.state = 'active';
    job.attempts += 1;
    const attempt = { id: job.id, name: job.name, attempt: job.attempts };
    try {
      await observeAttempt(this.#observers, spec, attempt, job.traceParent, () =>
        handler(structuredClone(job.payload), {
          ...attempt,
          signal: new AbortController().signal,
        }),
      );
      job.state = 'completed';
      return 'completed';
    } catch (error) {
      job.lastError = error instanceof Error ? error.message : String(error);
      const final = error instanceof UnrecoverableJobError || job.attempts >= spec.attempts;
      if (final) {
        job.state = 'failed';
        job.failedAt = this.#options.clock.now();
        return 'failed';
      }
      job.state = 'retry';
      const delayMs = spec.retryDelaySeconds * 1_000 * 2 ** (job.attempts - 1);
      job.runAfter = new Date(this.#options.clock.now().getTime() + delayMs);
      return 'retried';
    }
  }

  failures(since: Date, limit: number): Promise<FailedJobs> {
    return now(() => {
      const failed = this.#jobs
        .filter((job) => job.state === 'failed' && job.failedAt !== null && job.failedAt >= since)
        .sort((a, b) => (b.failedAt?.getTime() ?? 0) - (a.failedAt?.getTime() ?? 0));
      const counts = new Map<string, number>();
      for (const job of failed) counts.set(job.name, (counts.get(job.name) ?? 0) + 1);
      return {
        total: failed.length,
        byQueue: [...counts]
          .map(([queue, count]) => ({ queue, failed: count }))
          .sort((a, b) => b.failed - a.failed || (a.queue < b.queue ? -1 : 1)),
        latest: failed.slice(0, limit).map((job) => ({
          id: job.id,
          queue: job.name,
          failedAt: job.failedAt ?? this.#options.clock.now(),
          error: job.lastError,
        })),
      };
    });
  }

  /** Like pg-boss, gives a failed job one more attempt, due now. */
  retry(id: string): Promise<boolean> {
    return now(() => {
      const job = this.#jobs.find((candidate) => candidate.id === id);
      if (job?.state !== 'failed') return false;
      job.state = 'retry';
      job.failedAt = null;
      job.attempts = this.#spec(job.name).attempts - 1;
      job.runAfter = this.#options.clock.now();
      return true;
    });
  }

  #hasKey(name: string, key: string | null): boolean {
    return key !== null && this.#jobs.some((job) => job.name === name && job.key === key);
  }

  #spec(name: string): QueueSpec {
    const spec = this.#specs.get(name);
    if (!spec) throw new Error(`No queue is defined for job ${name}.`);
    return spec;
  }
}

/** Runs `operation` at once and turns a throw into a rejected promise, as an async method would. */
function now<T>(operation: () => T): Promise<T> {
  try {
    return Promise.resolve(operation());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}
