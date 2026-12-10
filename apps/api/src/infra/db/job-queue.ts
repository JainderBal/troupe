import { createHash } from 'node:crypto';
import { type Job, type JobResult, PgBoss } from 'pg-boss';
import type { FailedJobs } from '../../domain/system-status.js';
import {
  type EnqueueOptions,
  type JobFailures,
  type JobHandler,
  type JobPayload,
  type JobQueue,
  type QueueSpec,
  UnrecoverableJobError,
} from '../../ports/jobs.js';
import { NO_ERROR_REPORTER, type ErrorReporter } from '../../ports/error-reporter.js';
import type { Logger } from '../../ports/logger.js';
import { NO_TELEMETRY, type Telemetry } from '../../ports/telemetry.js';
import {
  type JobObservers,
  observeAttempt,
  splitTraceParent,
  TRACE_PARENT_KEY,
} from '../job-runs.js';
import type { TransactionClient } from './unit-of-work.js';

/**
 * The API and scripts only enqueue; the worker also runs jobs, fires schedules and cleans up old
 * jobs.
 */
export type JobQueueRole = 'api' | 'worker' | 'script';

export interface PgBossJobQueueOptions {
  /** A direct connection (not through a transaction pooler), like migrations use. */
  readonly url: string;
  readonly logger: Logger;
  readonly queues: readonly QueueSpec[];
  readonly role: JobQueueRole;
  /** The Postgres schema pg-boss installs its tables in. Default `pgboss`. */
  readonly schema?: string;
  /** How often an idle worker looks for jobs. Default 2 seconds; at least 0.5. */
  readonly pollingIntervalSeconds?: number;
  /** How long `stop()` waits for running jobs before it gives up on them. Default 30 seconds. */
  readonly stopTimeoutMs?: number;
  /**
   * The current unit of work's connection, if any (`PostgresUnitOfWork.currentClient`). A job
   * enqueued inside a unit is inserted on it, so it exists only if the unit commits.
   */
  readonly transaction?: () => TransactionClient | undefined;
  /** Traces each attempt and counts it (#59). None by default. */
  readonly telemetry?: Telemetry;
  /** Where a job that failed for good is reported (#59). Nowhere by default. */
  readonly errors?: ErrorReporter;
}

export type PgBossJobState = 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed';

/**
 * Jobs in Postgres through pg-boss. Each queue spec becomes a pg-boss queue with the same attempts,
 * exponential backoff and timeout, created (or updated) on `start()`. Jobs survive restarts, run
 * on whichever worker claims them first, and an attempt that outlives its timeout is retried.
 *
 * A job key becomes the job id (a UUID derived from queue and key), so a duplicate is refused by
 * the primary key for as long as pg-boss keeps the job: while it waits or runs, and for 7 days
 * after it finishes.
 *
 * Inside a unit of work, `enqueue` inserts the job in the unit's transaction: workers see it once
 * the unit commits, and never if it rolls back.
 */
export class PgBossJobQueue implements JobQueue, JobFailures {
  readonly #boss: PgBoss;
  /** pg-boss's schema, checked to be a plain name: the ops queries name it. */
  readonly #schema: string;
  readonly #logger: Logger;
  readonly #observers: JobObservers;
  readonly #specs: ReadonlyMap<string, QueueSpec>;
  readonly #pollingIntervalSeconds: number;
  readonly #stopTimeoutMs: number;
  readonly #transaction: () => TransactionClient | undefined;
  #started: Promise<void> | undefined;

  constructor(options: PgBossJobQueueOptions) {
    const worker = options.role === 'worker';
    this.#logger = options.logger;
    this.#observers = {
      logger: options.logger,
      telemetry: options.telemetry ?? NO_TELEMETRY,
      errors: options.errors ?? NO_ERROR_REPORTER,
    };
    this.#specs = new Map(options.queues.map((spec) => [spec.name, spec]));
    this.#pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2;
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 30_000;
    this.#transaction = options.transaction ?? (() => undefined);
    this.#schema = options.schema ?? 'pgboss';
    if (!/^[a-z_][a-z0-9_]*$/.test(this.#schema)) {
      throw new Error(`pg-boss's schema must be a plain lowercase name, not ${this.#schema}.`);
    }
    this.#boss = new PgBoss({
      connectionString: options.url,
      schema: this.#schema,
      application_name: `troupe-${options.role}-jobs`,
      max: worker ? 5 : 2,
      // Only the worker fires schedules and runs maintenance (expiry, retention, archiving).
      supervise: worker,
      schedule: worker,
      migrate: true,
    });
    // Without listeners an `error` event would crash the process.
    this.#boss.on('error', (error) => {
      this.#logger.error({ err: error.message }, 'job queue error');
    });
    this.#boss.on('warning', (warning) => {
      this.#logger.warn({ warning: warning.message }, 'job queue warning');
    });
  }

  /** Installs or migrates pg-boss's schema, then creates every queue or updates its settings. */
  start(): Promise<void> {
    this.#started ??= this.#start();
    return this.#started;
  }

  /** Stops polling and waits for running jobs (up to `stopTimeoutMs`), then closes the pool. */
  async stop(): Promise<void> {
    if (!this.#started) return;
    // A failed start leaves nothing to stop.
    const started = await this.#started.then(
      () => true,
      () => false,
    );
    this.#started = undefined;
    if (started) await this.#boss.stop({ graceful: true, timeout: this.#stopTimeoutMs });
  }

  async enqueue(
    name: string,
    payload: JobPayload,
    options: EnqueueOptions = {},
  ): Promise<string | null> {
    this.#spec(name);
    const client = this.#transaction();
    const traceParent =
      options.traceParent === undefined
        ? this.#observers.telemetry.traceParent()
        : options.traceParent;
    const data = traceParent === null ? payload : { ...payload, [TRACE_PARENT_KEY]: traceParent };
    return this.#boss.send(name, data, {
      ...(options.key === undefined ? {} : { id: uuidFromKey(name, options.key) }),
      ...(options.startAfter === undefined ? {} : { startAfter: options.startAfter }),
      ...(client && { db: { executeSql: (text, values) => client.query(text, values) } }),
    });
  }

  async schedule(name: string, cron: string, payload: JobPayload = {}): Promise<void> {
    this.#spec(name);
    await this.#boss.schedule(name, cron, payload, { tz: 'UTC' });
  }

  async work(name: string, handler: JobHandler): Promise<void> {
    const spec = this.#spec(name);
    await this.#boss.work<unknown>(
      name,
      {
        batchSize: spec.batchSize ?? 1,
        // Claims again at once while batches come back full. pg-boss ignores it for a batch of one.
        burstWhenBatchFull: true,
        pollingIntervalSeconds: this.#pollingIntervalSeconds,
        perJobResults: true,
      },
      async (jobs) => {
        const results: JobResult[] = [];
        for (const job of jobs) results.push(await this.#run(spec, job, handler));
        return results;
      },
    );
  }

  async failures(since: Date, limit: number): Promise<FailedJobs> {
    const db = this.#boss.getDb();
    const job = `${this.#schema}.job`;
    const counted = await db.executeSql(
      `select name, count(*)::int as failed from ${job}
        where state = 'failed' and completed_on >= $1
        group by name order by failed desc, name`,
      [since.toISOString()],
    );
    const listed = await db.executeSql(
      `select id, name, completed_on, output->>'message' as error from ${job}
        where state = 'failed' and completed_on >= $1
        order by completed_on desc, id limit $2`,
      [since.toISOString(), limit],
    );
    const byQueue = (counted.rows as { name: string; failed: number }[]).map(
      ({ name, failed }) => ({
        queue: name,
        failed,
      }),
    );
    return {
      total: byQueue.reduce((total, { failed }) => total + failed, 0),
      byQueue,
      latest: (
        listed.rows as {
          id: string;
          name: string;
          completed_on: Date | string;
          error: string | null;
        }[]
      ).map((row) => ({
        id: row.id,
        queue: row.name,
        failedAt: new Date(row.completed_on),
        error: row.error,
      })),
    };
  }

  async retry(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const found = await this.#boss
      .getDb()
      .executeSql(`select name from ${this.#schema}.job where id = $1 and state = 'failed'`, [id]);
    const [row] = found.rows as { name: string }[];
    if (row === undefined) return false;
    const result = await this.#boss.retry(row.name, id);
    return result.affected > 0;
  }

  /** A job's state, or null once pg-boss has deleted it (or never had it). */
  async state(name: string, id: string): Promise<PgBossJobState | null> {
    const [job] = await this.#boss.findJobs(name, { id });
    return job?.state ?? null;
  }

  async #start(): Promise<void> {
    await this.#boss.start();
    for (const spec of this.#specs.values()) {
      const settings = queueSettings(spec);
      await this.#boss.createQueue(spec.name, settings);
      await this.#boss.updateQueue(spec.name, settings);
    }
  }

  async #run(spec: QueueSpec, job: Job<unknown>, handler: JobHandler): Promise<JobResult> {
    const attempt = { id: job.id, name: job.name, attempt: job.retryCount + 1 };
    const { payload, traceParent } = splitTraceParent(job.data);
    try {
      await observeAttempt(this.#observers, spec, attempt, traceParent, () =>
        handler(payload, { ...attempt, signal: job.signal }),
      );
      return { id: job.id, status: 'completed' };
    } catch (error) {
      const unrecoverable = error instanceof UnrecoverableJobError;
      return {
        id: job.id,
        // `deadletter` fails the job without a retry.
        status: unrecoverable ? 'deadletter' : 'failed',
        output: { message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  #spec(name: string): QueueSpec {
    const spec = this.#specs.get(name);
    if (!spec) throw new Error(`No queue is defined for job ${name}.`);
    return spec;
  }
}

function queueSettings(spec: QueueSpec) {
  return {
    retryLimit: spec.attempts - 1,
    retryDelay: spec.retryDelaySeconds,
    retryBackoff: true,
    expireInSeconds: spec.timeoutSeconds,
  };
}

/** A job id: pg-boss refuses anything else where a uuid goes. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The job id for a key: a name-based UUID (version 5 layout over SHA-1) of the queue and the key,
 * so the same key always maps to the same id and two queues never share one.
 */
export function uuidFromKey(queue: string, key: string): string {
  const hex = createHash('sha1').update(`troupe-job-key\n${queue}\n${key}`).digest('hex');
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}
