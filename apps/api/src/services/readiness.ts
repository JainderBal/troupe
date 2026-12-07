import type { HealthCheck } from '../ports/health.js';
import type { Logger } from '../ports/logger.js';

export type ReadinessStatus = 'ready' | 'not_ready' | 'shutting_down';

export interface CheckResult {
  readonly name: string;
  readonly status: 'ok' | 'failing';
}

export interface ReadinessReport {
  readonly status: ReadinessStatus;
  readonly checks: readonly CheckResult[];
}

export const DEFAULT_CHECK_TIMEOUT_MS = 2_000;

/**
 * Decides whether this instance should receive traffic. It runs every registered check in
 * parallel, each with a timeout, and reports `shutting_down` once SIGTERM has been received so the
 * load balancer stops routing here before connections close. Failure details go to the log only:
 * the public report names the failing checks and nothing else.
 */
export class ReadinessService {
  readonly #checks: readonly HealthCheck[];
  readonly #logger: Logger;
  readonly #timeoutMs: number;
  #shuttingDown = false;

  constructor(
    checks: readonly HealthCheck[],
    logger: Logger,
    timeoutMs: number = DEFAULT_CHECK_TIMEOUT_MS,
  ) {
    this.#checks = checks;
    this.#logger = logger;
    this.#timeoutMs = timeoutMs;
  }

  get shuttingDown(): boolean {
    return this.#shuttingDown;
  }

  markShuttingDown(): void {
    this.#shuttingDown = true;
  }

  async report(): Promise<ReadinessReport> {
    if (this.#shuttingDown) return { status: 'shutting_down', checks: [] };
    const checks = await Promise.all(this.#checks.map((check) => this.#run(check)));
    const ready = checks.every((check) => check.status === 'ok');
    return { status: ready ? 'ready' : 'not_ready', checks };
  }

  async #run(check: HealthCheck): Promise<CheckResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`timed out after ${this.#timeoutMs} ms`));
      }, this.#timeoutMs);
    });
    try {
      await Promise.race([check.check(controller.signal), timeout]);
      return { name: check.name, status: 'ok' };
    } catch (error) {
      this.#logger.warn(
        { check: check.name, err: error instanceof Error ? error.message : String(error) },
        'readiness check failed',
      );
      return { name: check.name, status: 'failing' };
    } finally {
      clearTimeout(timer);
    }
  }
}
