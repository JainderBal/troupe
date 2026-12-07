import { type IncomingMessage, Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { createAdaptorServer, type HttpBindings } from '@hono/node-server';
import type { Logger } from '../ports/logger.js';

/**
 * At shutdown, a connection that has not sent a request gets this long to send one before it is
 * closed. Browsers open connections ahead of need, which would otherwise hold the shutdown until
 * its timeout.
 */
const UNUSED_CONNECTION_GRACE_MS = 1_000;

export interface HttpServerOptions {
  /** The app's fetch handler, for example `app.fetch`. */
  readonly fetch: (request: Request, env: HttpBindings) => Response | Promise<Response>;
  readonly port: number;
  /** Interface to bind; all interfaces when omitted. */
  readonly hostname?: string;
  readonly logger: Logger;
  /** After this long, connections still open are closed and shutdown completes anyway. */
  readonly shutdownTimeoutMs: number;
}

export interface RunningHttpServer {
  /** The bound port (useful with port 0 in tests). */
  readonly port: number;
  /**
   * Stops accepting connections, lets in-flight requests finish (their responses carry
   * `Connection: close`), closes idle connections, and those that sent no request after a second,
   * then resolves. Calling it again returns the same promise.
   */
  shutdown(): Promise<void>;
}

/** Starts an HTTP/1.1 server for the app and resolves once it is listening. */
export async function startHttpServer(options: HttpServerOptions): Promise<RunningHttpServer> {
  const { logger } = options;
  let closing = false;
  let inFlight = 0;

  const created = createAdaptorServer({
    fetch: async (request, env) => {
      inFlight += 1;
      try {
        const response = await options.fetch(request, env as HttpBindings);
        if (closing) {
          try {
            response.headers.set('Connection', 'close');
          } catch {
            // Immutable headers (for example a proxied fetch response): Node still closes the
            // socket once the server has stopped and the response is done.
          }
        }
        return response;
      } finally {
        inFlight -= 1;
        if (closing && inFlight === 0) server.closeIdleConnections();
      }
    },
  });
  if (!(created instanceof Server)) throw new Error('Expected an HTTP/1.1 server.');
  const server = created;
  // Connections that have not sent a request yet. `closeIdleConnections` leaves them alone, since
  // one may be on its way.
  const unused = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    unused.add(socket);
    socket.once('close', () => unused.delete(socket));
  });
  server.on('request', (request: IncomingMessage) => {
    unused.delete(request.socket);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.hostname, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  logger.info({ port }, 'listening');

  let stopped: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      closing = true;
      logger.info({ inFlight }, 'closing the server');
      const force = setTimeout(() => {
        logger.warn({ inFlight }, 'shutdown timeout: closing remaining connections');
        server.closeAllConnections();
      }, options.shutdownTimeoutMs);
      force.unref();
      const closeUnused = setTimeout(
        () => {
          for (const socket of unused) socket.destroy();
        },
        Math.min(UNUSED_CONNECTION_GRACE_MS, options.shutdownTimeoutMs),
      );
      closeUnused.unref();
      server.close(() => {
        clearTimeout(force);
        clearTimeout(closeUnused);
        logger.info({}, 'server closed');
        resolve();
      });
      server.closeIdleConnections();
    });
    return stopped;
  };

  return { port, shutdown };
}
