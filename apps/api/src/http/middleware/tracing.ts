import type { Context, MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import type { Telemetry } from '../../ports/telemetry.js';
import type { AppEnv } from '../types.js';

/**
 * The route a request matched, as its pattern (`/api/v1/projects/:projectId`): the last route that
 * matched it, which is its endpoint when it has one. Never the raw path, which can hold a project
 * page's token (#92).
 */
export function routeOf(c: Context<AppEnv>): string {
  return routePath(c, -1) || 'unmatched';
}

/**
 * Traces every request (#59): a server span named for its method and route, with its status, and
 * its duration in `http.server.request.duration`. A 5xx answer fails the span. A caller's own
 * `traceparent` is not continued: requests come from the internet, so each starts its own trace.
 */
export function tracing(telemetry: Telemetry): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method;
    const started = performance.now();
    await telemetry.span(
      method,
      { kind: 'server', attributes: { 'http.request.method': method } },
      async (span) => {
        await next();
        const route = routeOf(c);
        const status = c.res.status;
        span.rename(`${method} ${route}`);
        span.setAttributes({ 'http.route': route, 'http.response.status_code': status });
        if (status >= 500) span.fail(String(status));
        telemetry.record('http.server.request.duration', (performance.now() - started) / 1_000, {
          'http.request.method': method,
          'http.route': route,
          'http.response.status_code': status,
        });
      },
    );
  };
}
