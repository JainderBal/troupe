import { createContainer, loadConfigOrExit } from './container.js';
import { runMigrations } from './infra/db/migrate.js';
import { reportCrashes } from './infra/process-errors.js';
import { JOBS } from './jobs/index.js';

/**
 * Entry point of the background worker: it runs the jobs in Postgres and fires their schedules.
 *
 * Shutdown on SIGTERM (or SIGINT): the worker stops taking jobs, waits for running ones (up to 30
 * seconds), releases resources and exits 0. A second signal exits immediately.
 */
const config = loadConfigOrExit();
const container = createContainer(config, { role: 'worker' });
const { logger } = container;
// An error nothing caught is logged and reported before the process exits (#59).
reportCrashes(container);

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (config.data.driver === 'memory') {
  // With memory data, jobs live in the API process, which runs them itself.
  logger.info({}, 'worker not needed: with memory data the API runs jobs itself');
  await container.close();
  process.exit(0);
}

try {
  // Migrations take an advisory lock, so the API and the worker can both run them at start.
  await runMigrations({ url: config.data.directUrl.reveal(), logger });
  await container.start();
} catch (error) {
  logger.error({ err: message(error) }, 'worker failed to start');
  await container.close().catch(() => undefined);
  process.exit(1);
}
logger.info({ jobs: JOBS.map((job) => job.name) }, 'worker started');

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) {
      logger.warn({ signal }, 'second signal: exiting now');
      process.exit(1);
    }
    stopping = true;
    logger.info({ signal }, 'shutdown requested');
    container.close().then(
      () => {
        logger.info({}, 'worker stopped');
        process.exit(0);
      },
      (error: unknown) => {
        logger.error({ err: message(error) }, 'shutdown failed');
        process.exit(1);
      },
    );
  });
}
