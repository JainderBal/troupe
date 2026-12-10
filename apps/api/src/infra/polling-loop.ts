import type { ErrorReporter } from '../ports/error-reporter.js';
import type { Logger } from '../ports/logger.js';

export interface PollingLoopOptions {
  /** For log lines, for example `outbox relay`. */
  readonly name: string;
  /** One round of work. Returns how much it did; the loop goes again at once while that is > 0. */
  readonly run: () => Promise<number>;
  /** How long the loop waits after a round that found nothing, unless woken earlier. */
  readonly idleMs: number;
  /** How long the loop waits after a round that failed. Waking does not cut it short. */
  readonly failureBackoffMs: number;
  readonly logger: Logger;
  /**
   * Where a loop that starts failing is reported (#59): its first failed round after one that
   * worked, so an outage is one report, not one a round.
   */
  readonly errors?: ErrorReporter;
}

/**
 * Runs `run` over and over in the background: straight away while there is work, otherwise after
 * `idleMs`, or sooner when `wake()` is called (for example on a Postgres notification). A failed
 * round is logged and retried after `failureBackoffMs`; the first of a run of failures is reported.
 */
export class PollingLoop {
  readonly #options: PollingLoopOptions;
  #running = false;
  #woken = false;
  #failing = false;
  #done: Promise<void> | undefined;
  #interrupt: (() => void) | undefined;

  constructor(options: PollingLoopOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#done) return;
    this.#running = true;
    this.#done = this.#loop();
  }

  /** Asks for a round now. A round in progress is followed by another one. */
  wake(): void {
    this.#woken = true;
    this.#interrupt?.();
  }

  /** Stops after the round in progress, if any, and waits for it. */
  async stop(): Promise<void> {
    this.#running = false;
    this.#interrupt?.();
    await this.#done;
    this.#done = undefined;
  }

  async #loop(): Promise<void> {
    while (this.#running) {
      this.#woken = false;
      let handled: number;
      try {
        handled = await this.#options.run();
      } catch (error) {
        this.#options.logger.error(
          { loop: this.#options.name, err: error instanceof Error ? error.message : String(error) },
          'polling loop round failed',
        );
        if (!this.#failing) {
          this.#failing = true;
          this.#options.errors?.report(error, { source: 'loop', where: this.#options.name });
        }
        await this.#wait(this.#options.failureBackoffMs, false);
        continue;
      }
      this.#failing = false;
      if (handled > 0 || this.#woken) continue;
      await this.#wait(this.#options.idleMs, true);
    }
  }

  /** Waits `ms`, or less when stopped or (if `wakeable`) woken. */
  #wait(ms: number, wakeable: boolean): Promise<void> {
    if (!this.#running) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.#interrupt = undefined;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.#interrupt = () => {
        if (!this.#running || (wakeable && this.#woken)) finish();
      };
    });
  }
}
