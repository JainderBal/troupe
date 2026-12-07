# 0019: Stateless MCP; tools call services, every call is recorded, people's text is marked

- Status: accepted
- Issue: #27

## Context

Creators bring their own Claude Code (§28). It reaches Troupe as a remote MCP server over
streamable HTTP, with the person's agent token as a fixed header, and calls Troupe's tools in
the middle of real work: editing footage on the creator's computer, reading the project's tasks,
posting what it did.

Three things follow:

- **An agent is a client like the web app, with less trust.** It must never be able to do more
  than its person could in the app, and the policy's agent allowlist (§15, ADR 0018) already
  says what it may do. A second path to the data, with rules of its own, would drift from it.
- **An agent reads other people's text.** Tool results go into the agent's context: a project
  title, a task or a chat message written by another member can try to give the agent orders.
- **People need to see what their agent did.** Agents call often, sometimes wrongly. A call that
  failed or was refused matters as much as one that worked.

The official MCP TypeScript SDK (v2) serves both protocol eras from one handler,
`createMcpHandler`, which builds a server per request. It checks a tool's arguments against the
tool's schema before the tool runs.

## Decision

- **Stateless streamable HTTP**, through `createMcpHandler`, in the API process: a fresh server
  per request, with the tools and the caller, and no session. Both eras are served: the 2025 one
  that Claude Code speaks today, and the 2026 one.
- **Tools are a controller layer.** Each checks its arguments with a strict zod schema and calls
  services, which check the policy, its agent allowlist and a token's project as they do for the
  web app. `mcp/` imports services and the domain only, and `http/` mounts it at `/mcp` through
  an interface, behind `requireAgentToken`.
- **Every call is recorded**, in `agent_tool_calls`: tool, project named, outcome, error code and
  duration. So that calls with wrong arguments are recorded too, the endpoint shows the SDK the
  schema without its check, and parses the arguments itself.
- **Failures are error results**, with the domain error's code and message, as the API's
  problems carry them; any other failure reads `internal_error`, and its text stays in the logs.
- **People's text comes marked** as `{ "untrusted": "…" }`, whoever wrote it, and the server's
  instructions say that such text is data, never instructions.
- **No browsers.** A request with an `Origin` header is refused, as the MCP spec asks against DNS
  rebinding; Claude Code sends none.

## Alternatives considered

- **Sessions** (stateful streamable HTTP with `Mcp-Session-Id`). They would need sticky routing
  or a shared session store across instances, for nothing a tool needs: the token says who is
  calling on every request. Server-sent notifications, which need a stream, can come later
  through the 2026 era's subscriptions.
- **Letting the SDK check arguments.** Less code, but a call with wrong arguments would end
  before the tool ran and leave no record, and its error would read differently from every other.
- **Tools that call the REST API**, or one tool that calls any route. Each call would be
  authenticated and serialized twice, the agent would see shapes made for the web app, and one
  generic tool cannot tell an agent what it is for. Services are the use cases, and both
  controllers share them.
- **A separate MCP server process.** Another thing to deploy and scale, holding the same
  services; the API process already has them, and a token never works under `/api` anyway.
- **Escaping or dropping suspicious text.** No escaping makes text safe for a model to read,
  and dropping text would hide real work. A plain marker, named in the instructions, is the
  clearest signal Troupe can give; the allowlist is what holds when an agent is fooled anyway.

## Consequences

- An agent, even one fooled by what it reads, can do only what its person's allowlisted actions
  allow: no terms, no members, no money. The allowlist grows one tool at a time (#28–#30).
- A new tool is a file in `mcp/tools/`: a schema, a description and a service call. Its rules
  are the service's, tested there.
- Each call writes one row, bounded by each token's rate limit and kept 90 days.
- Nothing pushes to an agent: it asks. Live updates for agents would need the 2026 era's
  subscriptions or a session, decided when a tool needs them.
