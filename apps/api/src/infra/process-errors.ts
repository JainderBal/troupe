import type { ErrorReporter } from '../ports/error-reporter.js';
import type { Logger } from '../ports/logger.js';

/** How long a crashing process waits for its report to be sent. */
const CRASH_REPORT_TIMEOUT_MS = 2_000;

/** The events a crash comes from, and how the process ends: `process` itself, or a test's. */
export interface CrashingProcess {
  on(
    event: 'uncaughtException' | 'unhandledRejection',
    listener: (error: unknown) => void,
  ): unknown;
  exit(code: number): void;
}

/**
 * Reports an error nothing caught (#59), then exits 1 as Node would have: the crash is logged,
 * reported to the error tracker, and the process exits once the report is sent, or after two
 * seconds.
 */
export function reportCrashes(
  deps: { readonly logger: Logger; readonly errors: ErrorReporter },
  target: CrashingProcess = process,
): void {
  let crashing = false;
  const crash = (error: unknown, origin: string) => {
    deps.logger.error(
      {
        origin,
        err:
          error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : String(error),
      },
      'uncaught error',
    );
    if (crashing) return;
    crashing = true;
    deps.errors.report(error, { source: 'process', where: origin });
    void deps.errors.flush(CRASH_REPORT_TIMEOUT_MS).finally(() => {
      target.exit(1);
    });
  };
  target.on('uncaughtException', (error) => {
    crash(error, 'uncaughtException');
  });
  target.on('unhandledRejection', (reason) => {
    crash(reason, 'unhandledRejection');
  });
}
