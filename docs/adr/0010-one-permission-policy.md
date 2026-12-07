# 0010: One permission policy, checked in services

- Status: accepted
- Issue: #13

## Context

Every project feature from here on (invitations, terms, tasks, chat, payouts, events) needs to
know who may do what. Creators reach Troupe two ways: the web app, and their own Claude Code
through MCP (#26), which must never accept terms, approve work, manage members or move money.
HTTP routes and MCP tools both call services, and a rule kept in only one of them would let the
other skip it. People outside a project should not learn that it exists.

## Decision

- One policy table in `domain/policies.ts`: a grant per role for each action (`yes`, `no`, `own`)
  and whether a done project still allows it. `decide` checks the agent allowlist, then the role,
  then a done project.
- Services check it, through `Authz`, never controllers. HTTP routes and MCP tools stay thin.
- Non-members get the same 404 as for a missing project. Members refused by role get a 403 naming
  the action; changes to a done project get a 409.
- `Authz.access` checks membership before taking the project's row lock, and re-reads it under
  the lock.
- The table is tested by a hand-written copy of it, and every HTTP operation is listed in a route
  permission matrix with who may call it, which fails for any route not listed.

## Alternatives considered

- **Checks in route middleware.** MCP tools would need their own copy, and checks that depend on
  the loaded item (`own` grants, a done project) do not fit before the handler runs.
- **A policy engine or roles in Clerk.** More moving parts for two roles, and Clerk does not know
  Troupe's projects.
- **403 for non-members.** Confirms that a project id exists.
- **A per-action list of agent refusals.** An allowlist fails closed: a new action is refused to
  agents until someone decides otherwise.

## Consequences

- A new action is a row in `POLICY`, a row in the policy test table, and an entry in the route
  matrix for each route that takes it.
- Agents can only read projects until later issues widen the allowlist, each with a reason.
- Every project-scoped call reads the membership, one indexed lookup.
