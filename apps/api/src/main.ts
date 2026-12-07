import { createContainer, loadConfigOrExit } from './container.js';
import { startHttpServer } from './http/server.js';

/**
 * Entry point of the HTTP server.
 *
 * Shutdown on SIGTERM (or SIGINT): readiness turns to `shutting_down`, the server stops accepting
 * connections, in-flight requests finish, resources are released, then the process exits 0. A
 * second signal exits immediately.
 */
const config = loadConfigOrExit();
const container = createContainer(config);
const { logger } = container;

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
