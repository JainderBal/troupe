import {
  type CallToolResult,
  Client,
  type FetchLike,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { expect } from 'vitest';
import type { Problem } from '../http/problem.js';
import { createTestApp, type TestAppOptions } from './http.js';
import { signedInAs } from './identity.js';

export const MCP_ORIGIN = 'http://troupe.test';
export const ERAS = ['legacy', 'auto'] as const;
export type Era = (typeof ERAS)[number];
/** Claude Code speaks the 2025 protocol today; a client that probes gets the 2026 one. */
export const PROTOCOL: Readonly<Record<Era, RegExp>> = { legacy: /^2025-/, auto: /^2026-/ };

const clients: Client[] = [];

/** Closes every client the tests connected: call it after each test. */
export async function closeMcpClients(): Promise<void> {
  await Promise.all(clients.splice(0).map((client) => client.close()));
}

/**
 * The real app in memory, reached by the official MCP client (#27) the way Claude Code reaches
 * it: streamable HTTP to `/mcp`, with the agent token as a fixed header.
 */
export function createMcpTestbed(options: TestAppOptions = {}) {
  const testApp = createTestApp(options);
  const { app, projects } = testApp;
  const fetchApp: FetchLike = async (url, init) => app.request(url, init);

  const api = async (method: string, path: string, name: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status).toBeLessThan(300);
    return response.status === 204 ? null : ((await response.json()) as Record<string, unknown>);
  };
  const userId = async (name: string) => (await api('GET', '/api/v1/me', name))?.id as string;
  const project = async (name: string, title: string) =>
    (await api('POST', '/api/v1/projects', name, { title }))?.id as string;
  const issue = async (name: string, body: Record<string, unknown> = {}) =>
    (await api('POST', '/api/v1/me/tokens', name, { name: 'Studio MacBook', ...body })) as {
      token: { id: string; name: string };
      secret: string;
    };

  /** Connects as Claude Code does once `claude mcp add` gave it an endpoint and its headers. */
  const connectTo = async (
    endpoint: string,
    headers: Record<string, string>,
    era: Era = 'legacy',
  ) => {
    const client = new Client(
      { name: 'troupe-tests', version: '1.0.0' },
      { versionNegotiation: { mode: era } },
    );
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      fetch: fetchApp,
      requestInit: { headers },
    });
    await client.connect(transport);
    clients.push(client);
    return client;
  };
  const connect = (secret: string, era: Era = 'legacy') =>
    connectTo(`${MCP_ORIGIN}/mcp`, { Authorization: `Bearer ${secret}` }, era);
  const calls = (tokenId: string) => projects.agentToolCallRepository.listForToken(tokenId, 50);

  /** A `tools/call` posted by hand, for what a client would not send or would not show. */
  const post = (headers: Record<string, string>) =>
    app.request(`${MCP_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'whoami', arguments: {} },
      }),
    });

  return { ...testApp, fetchApp, api, userId, project, issue, connect, connectTo, calls, post };
}

export function outputOf(result: CallToolResult): Record<string, unknown> {
  expect(result.isError ?? false).toBe(false);
  const [content] = result.content;
  expect(content?.type).toBe('text');
  const output = JSON.parse(content?.type === 'text' ? content.text : 'null') as unknown;
  expect(result.structuredContent).toEqual(output);
  return output as Record<string, unknown>;
}

export function errorOf(result: CallToolResult) {
  expect(result.isError).toBe(true);
  return (result.structuredContent as { error: { code: string; message: string } }).error;
}

export async function problemOf(response: Response, status: number): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  return (await response.json()) as Problem;
}
