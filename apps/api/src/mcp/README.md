# mcp

The MCP controller layer (#27): the tools creators' own Claude Code calls through `/mcp`. Like `http/`, each tool checks its input with zod and calls services; it holds no business rules.

- `server.ts`: the endpoint, stateless over streamable HTTP. Each call is checked, run and recorded (`AgentCallService.track`), and errors come back as error results.
- `registry.ts`: what a tool is (`defineTool`) and the services tools may call.
- `results.ts`: how outputs and errors read to an agent.
- `untrusted.ts`: people's text comes as `{ "untrusted": "…" }`, and the server's instructions say what that means.
- `tools/`: the tools, by area.

Imports: `services/` and `domain/` only (`mcp-sees-only-services`). `http/` mounts the endpoint at `/mcp` behind `requireAgentToken`, through an interface of its own.
