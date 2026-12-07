import { createContainer, loadConfigOrExit } from './container.js';

/**
 * Entry point of the background worker. Job handlers are registered in #7; for now it validates
 * the configuration, builds the composition root and exits.
 */
const container = createContainer(loadConfigOrExit());
container.logger.info({}, 'worker has no job handlers yet');
await container.close();
