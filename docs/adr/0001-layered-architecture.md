# ADR-0001: Layered architecture with one composition root

- Status: accepted
- Date: 2026-12-07
- Issue: #2

## Context

Troupe's backend has two kinds of callers (people through HTTP, their Claude Code through MCP),
background jobs, money movement through Stripe, and several external services. Business rules
such as "agents can never approve a review" or "a split must add up to 100%" must hold no matter
which door a request comes through. The code also has to be testable without Postgres, Stripe
or Clerk for most tests.

## Decision

- Split `apps/api/src` into layers: `domain` → `ports` → `repositories` → `services` →
  controllers (`http`, `mcp`, `jobs`), with `infra` implementing ports and repositories.
- Business rules live in `domain` and `services` only. Controllers validate input, call one
  service method and map the result.
- `container.ts` is the only place that chooses implementations (memory or Postgres, real or
  fake adapters).
- Every repository has an in-memory version that passes the same contract tests as the Postgres
  version.
- The import rules are enforced by dependency-cruiser in `verify`, not by convention.

## Consequences

- HTTP and MCP share the same services, so a rule written once applies to both.
- Most tests run in memory and fast; Postgres-specific behaviour (locks, transactions) is covered
  by contract and integration tests against a real database.
- More files and interfaces than a framework-first layout. That cost is accepted for clear
  boundaries and testability.
