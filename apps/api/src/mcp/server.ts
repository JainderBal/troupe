import {
  type AuthInfo,
  type CallToolResult,
  createMcpHandler,
  McpServer,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { isUuid } from '../domain/ids.js';
import type { AgentCaller, AgentCallService } from '../services/agent-calls.js';
import type { AgentTool, McpServices } from './registry.js';
import { invalidInput, toolError, toolResult } from './results.js';
import { agentTools } from './tools/index.js';
import { SERVER_INSTRUCTIONS } from './untrusted.js';

/** The MCP surface's own version, raised when a tool changes in a way agents would notice. */
const SERVER_INFO = { name: 'troupe', title: 'Troupe', version: '1.0.0' };

/** Where the caller rides on the SDK's `AuthInfo`, from the HTTP door to the tools. */
const CALLER = 'troupeCaller';

export interface McpEndpointOptions {
  /** Problems the transport meets outside any tool, such as a request it cannot read. */
  readonly onError: (error: Error) => void;
}

/** The MCP endpoint (#27): one request in, one response out, for a caller already let in. */
export interface McpEndpoint {
  handle(request: Request, caller: AgentCaller): Promise<Response>;
  close(): Promise<void>;
}

/**
 * Serves MCP over streamable HTTP, statelessly: every request gets a fresh server holding the
 * caller's tools, so nothing about a session lives between requests or between instances. Both
 * protocol eras are served, the 2025 one (where Claude Code is today) through the SDK's stateless
 * fallback.
 *
 * The caller must already be authenticated (`requireAgentToken`); this layer never sees a token.
 */
export function createMcpEndpoint(services: McpServices, options: McpEndpointOptions): McpEndpoint {
  const tools = agentTools(services);
  const handler = createMcpHandler(
    ({ authInfo }) => serverFor(tools, services.agentCalls, callerOf(authInfo)),
    { onerror: options.onError },
  );
  return {
    handle: (request, caller) => handler.fetch(request, { authInfo: authInfoOf(caller) }),
    close: () => handler.close(),
  };
}

function serverFor(
  tools: readonly AgentTool[],
  agentCalls: AgentCallService,
  caller: AgentCaller,
): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: advertised(tool.input),
        annotations: { title: tool.title, readOnlyHint: tool.readOnly, openWorldHint: false },
      },
      (args) => call(tool, agentCalls, caller, args),
    );
  }
  return server;
}

/**
 * Runs one call and records it, whatever happens: arguments that do not fit, a refusal, a
 * failure. Errors come back as error results the agent can read, never as protocol errors.
 */
async function call(
  tool: AgentTool,
  agentCalls: AgentCallService,
  caller: AgentCaller,
  args: unknown,
): Promise<CallToolResult> {
  try {
    const output = await agentCalls.track(
      caller,
      {
        tool: tool.name,
        projectId: namedProject(args) ?? caller.actor.projectId ?? null,
        projectOf: (result) => tool.projectOf?.(result) ?? null,
        taskOf: (result) => tool.taskOf?.(result) ?? null,
        session: tool.session,
      },
      async () => {
        const input = tool.input.safeParse(args ?? {});
        if (!input.success) throw invalidInput(input.error);
        return tool.run(caller, input.data);
      },
    );
    return toolResult(output);
  } catch (error) {
    return toolError(error);
  }
}

/**
 * The tool's schema as agents see it in `tools/list`, without the SDK checking arguments before
 * the call: the tool checks them itself, so a call with wrong arguments is recorded like any other.
 */
function advertised(schema: z.ZodObject): StandardSchemaWithJSON {
  return {
    '~standard': {
      version: 1,
      vendor: 'troupe',
      validate: (value: unknown) => ({ value }),
      jsonSchema: schema['~standard'].jsonSchema,
    },
  };
}

/** The project a call names, for its record, when it names one by a well-formed id. */
function namedProject(args: unknown): string | null {
  if (typeof args !== 'object' || args === null || !('projectId' in args)) return null;
  const { projectId } = args;
  return typeof projectId === 'string' && isUuid(projectId) ? projectId : null;
}

/** The token's id rides as the SDK's token: nothing past the door needs the secret. */
function authInfoOf(caller: AgentCaller): AuthInfo {
  return {
    token: caller.tokenId,
    clientId: caller.tokenId,
    scopes: [],
    extra: { [CALLER]: caller },
  };
}

function callerOf(authInfo: AuthInfo | undefined): AgentCaller {
  const caller = authInfo?.extra?.[CALLER];
  if (!isCaller(caller)) throw new Error('An MCP request reached the server without its caller.');
  return caller;
}

function isCaller(value: unknown): value is AgentCaller {
  return (
    typeof value === 'object' &&
    value !== null &&
    'actor' in value &&
    'tokenId' in value &&
    typeof value.tokenId === 'string'
  );
}
