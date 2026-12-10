import { createContainer, loadConfigOrExit, runsJobs } from './container.js';
import { startHttpServer } from './http/server.js';
import { runMigrations } from './infra/db/migrate.js';
import { reportCrashes } from './infra/process-errors.js';
import { JOBS } from './jobs/index.js';

/**
 * Entry point of the HTTP server.
 *
 * Shutdown on SIGTERM (or SIGINT): readiness turns to `shutting_down`, realtime streams end (their
 * clients reconnect elsewhere), the server stops accepting connections, in-flight requests finish,
 * resources are released, then the process exits 0. A second signal exits immediately.
 */
const config = loadConfigOrExit();
const container = createContainer(config);
const { logger } = container;
// An error nothing caught is logged and reported before the process exits (#59).
reportCrashes(container);

// Pending migrations run before the server accepts traffic. An advisory lock makes concurrent
// starts safe; a failure stops the process rather than serving an old schema.
if (config.data.driver === 'postgres') {
  try {
    await runMigrations({ url: config.data.directUrl.reveal(), logger });
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      'migrations failed',
    );
    process.exit(1);
  }
}

// The job queue starts before traffic arrives, so the first request can already enqueue jobs.
try {
  await container.start();
} catch (error) {
  logger.error(
    { err: error instanceof Error ? error.message : String(error) },
    'job queue failed to start',
  );
  await container.close().catch(() => undefined);
  process.exit(1);
}
// With memory data, or RUN_WORKER on a host with no worker service (#32), jobs run here too.
if (runsJobs(config, 'api')) {
  logger.info({ jobs: JOBS.map((job) => job.name) }, 'jobs run in this process');
}

const server = await startHttpServer({
  fetch: container.app.fetch,
  port: config.port,
  logger,
  shutdownTimeoutMs: config.http.shutdownTimeoutMs,
});

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) {
      logger.warn({ signal }, 'second signal: exiting now');
      process.exit(1);
    }
    stopping = true;
    logger.info({ signal }, 'shutdown requested');
    container.readiness.markShuttingDown();
    // Live streams never finish on their own: end them, so the server can.
    container.realtime.endAll();
    server
      .shutdown()
      .then(() => container.close())
      .then(
        () => {
          logger.info({}, 'shutdown complete');
          process.exit(0);
        },
        (error: unknown) => {
          logger.error(
            { err: error instanceof Error ? error.message : String(error) },
            'shutdown failed',
          );
          process.exit(1);
        },
      );
  });
}
