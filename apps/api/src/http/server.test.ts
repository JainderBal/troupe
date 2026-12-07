import { Agent, get, type IncomingHttpHeaders } from 'node:http';
import { connect } from 'node:net';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryLogger } from '../testing/memory-logger.js';
import { type RunningHttpServer, startHttpServer } from './server.js';

interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

function request(port: number, path: string, agent: Agent | false = false): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = get({ host: '127.0.0.1', port, path, agent }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
      });
      response.on('error', reject);
    });
    outgoing.on('error', reject);
  });
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('startHttpServer', () => {
  const servers: RunningHttpServer[] = [];
  const agents: Agent[] = [];
  afterEach(async () => {
    for (const agent of agents.splice(0)) agent.destroy();
    await Promise.all(servers.splice(0).map((server) => server.shutdown()));
  });

  async function start(app: Hono, shutdownTimeoutMs = 5_000) {
    const logger = new MemoryLogger();
    const server = await startHttpServer({
      fetch: app.fetch,
      port: 0,
      hostname: '127.0.0.1',
      logger,
      shutdownTimeoutMs,
    });
    servers.push(server);
    return { server, logger };
  }

  function keepAliveAgent() {
    const agent = new Agent({ keepAlive: true });
    agents.push(agent);
    return agent;
  }

  it('serves requests and logs the bound port', async () => {
    const app = new Hono().get('/hello', (c) => c.text('hi'));
    const { server, logger } = await start(app);
    expect(server.port).toBeGreaterThan(0);
    expect(logger.find('listening')?.fields).toEqual({ port: server.port });
    expect(await request(server.port, '/hello')).toMatchObject({ status: 200, body: 'hi' });
  });

  it('lets in-flight requests finish, refuses new connections, then resolves', async () => {
    const started = gate();
    const release = gate();
    const app = new Hono()
      .get('/slow', async (c) => {
        started.open();
        await release.opened;
        return c.text('finished');
      })
      .get('/fast', (c) => c.text('fast'));
    const { server, logger } = await start(app);

    const inFlight = request(server.port, '/slow', keepAliveAgent());
    await started.opened;

    let done = false;
    const stopping = server.shutdown().then(() => {
      done = true;
    });
    expect(server.shutdown()).toBe(server.shutdown());

    await expect(request(server.port, '/fast')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(done).toBe(false);

    release.open();
    const reply = await inFlight;
    expect(reply.status).toBe(200);
    expect(reply.body).toBe('finished');
    expect(reply.headers.connection).toBe('close');

    await stopping;
    expect(done).toBe(true);
    expect(logger.find('closing the server')?.fields).toEqual({ inFlight: 1 });
    expect(logger.find('server closed')).toBeDefined();
  });

  it('does not wait for idle keep-alive connections', async () => {
    const app = new Hono().get('/hello', (c) => c.text('hi'));
    const { server } = await start(app);
    const agent = keepAliveAgent();
    const reply = await request(server.port, '/hello', agent);
    expect(reply.headers.connection).toBe('keep-alive');
    await server.shutdown();
  });

  it('closes a connection that sent no request after a grace period, not at the timeout', async () => {
    const { server } = await start(new Hono(), 20_000);
    // As a browser opens one ahead of need.
    const unused = connect(server.port, '127.0.0.1');
    await new Promise((resolve) => unused.once('connect', resolve));
    unused.on('error', () => undefined);
    const closed = new Promise((resolve) => unused.once('close', resolve));
    // Let the server accept it: one still in the backlog is refused when the server closes.
    await new Promise((resolve) => setTimeout(resolve, 100));

    const started = performance.now();
    await server.shutdown();
    await closed;
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(4_000);
  });

  it('closes connections that outlive the shutdown timeout', async () => {
    const started = gate();
    const app = new Hono().get('/stuck', async (c) => {
      started.open();
      await new Promise(() => undefined);
      return c.text('never');
    });
    const { server, logger } = await start(app, 50);

    const stuck = request(server.port, '/stuck').catch((error: unknown) => error);
    await started.opened;
    await server.shutdown();

    expect(await stuck).toMatchObject({ code: 'ECONNRESET' });
    expect(logger.find('shutdown timeout: closing remaining connections')?.level).toBe('warn');
  });

  it('fails to start when the port is taken', async () => {
    const { server } = await start(new Hono());
    await expect(
      startHttpServer({
        fetch: new Hono().fetch,
        port: server.port,
        hostname: '127.0.0.1',
        logger: new MemoryLogger(),
        shutdownTimeoutMs: 100,
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});
