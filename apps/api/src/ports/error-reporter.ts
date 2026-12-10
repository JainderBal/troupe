/** Where an unexpected error happened: names and ids of Troupe's own, never personal data. */
export interface ErrorContext {
  /**
   * `http` for a request, `mcp` for a tool call from Claude Code, `job` for a job that failed for
   * good, `loop` for a background loop, `process` for an error nothing caught.
   */
  readonly source: 'http' | 'mcp' | 'job' | 'loop' | 'process';
  /** The route's pattern, the tool's or the queue's name, or the loop's. */
  readonly where?: string;
  /** The request's or the job's id. */
  readonly id?: string;
}

/**
 * Reports unexpected errors to an error tracker (#59): Sentry when `SENTRY_DSN` is set. A report
 * is scrubbed of personal data before it leaves the process. Domain errors are answers, not
 * failures, and are never reported.
 */
export interface ErrorReporter {
  /** Never throws and never waits: the report is sent in the background. */
  report(error: unknown, context: ErrorContext): void;
  /** Waits for reports still being sent, up to `timeoutMs`, as the process stops. */
  flush(timeoutMs: number): Promise<void>;
}

/** Without an error tracker, errors are only logged. */
export const NO_ERROR_REPORTER: ErrorReporter = {
  report: () => undefined,
  flush: () => Promise.resolve(),
};
