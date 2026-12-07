import { createContainer } from './container.js';

/**
 * Entry point of the HTTP server. The server itself, config validation and graceful shutdown are
 * wired in #3 and #4; for now this only proves the composition root builds.
 */
createContainer();
