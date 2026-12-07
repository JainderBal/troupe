/**
 * Applies pending migrations to the configured database: `node --run db:migrate` in apps/api.
 * The server also runs them at startup, so this is for local work and one-off deploy steps.
 */
import { loadConfigOrExit } from '../src/container.js';
import { runMigrations } from '../src/infra/db/migrate.js';
import { createPinoLogger } from '../src/infra/pino-logger.js';

const config = loadConfigOrExit();
if (config.data.driver !== 'postgres') {
  process.stderr.write(
    'DATA_DRIVER is memory, so there is nothing to migrate. Set DATABASE_URL.\n',
  );
  process.exit(1);
}
await runMigrations({
  url: config.data.directUrl.reveal(),
  logger: createPinoLogger({ level: 'info', base: { service: 'troupe-migrate' } }),
});
