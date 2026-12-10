import type { ErrorContext, ErrorReporter } from '../ports/error-reporter.js';

/** Keeps every error reported, for tests to check what reached the error tracker (#59). */
export class RecordingErrorReporter implements ErrorReporter {
  readonly reports: { readonly error: unknown; readonly context: ErrorContext }[] = [];
  flushes = 0;

  report(error: unknown, context: ErrorContext): void {
    this.reports.push({ error, context });
  }

  flush(): Promise<void> {
    this.flushes += 1;
    return Promise.resolve();
  }
}
