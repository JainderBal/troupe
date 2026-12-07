import type { Logger } from '../ports/logger.js';

/**
 * One log line per failed attempt, with the job id, so a failure can be traced in both queue
 * versions: a warning while retries remain, an error once the job has failed for good.
 */
export function logJobFailure(
  logger: Logger,
  job: { readonly id: string; readonly name: string; readonly attempt: number },
  error: unknown,
  final: boolean,
): void {
  const fields = {
    job: job.name,
    jobId: job.id,
    attempt: job.attempt,
    err: error instanceof Error ? error.message : String(error),
  };
  if (final) logger.error(fields, 'job failed');
  else logger.warn(fields, 'job attempt failed; it will be retried');
}
