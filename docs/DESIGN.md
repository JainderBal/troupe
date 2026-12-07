# Troupe design

This document explains how Troupe's backend is built and why. It grows with every pull request;
each section names the issue that introduced it.

## 1. What Troupe is

Troupe is where a group of creators who already know each other run a collab from start to
finish: they agree on the deal, do the work with their **own Claude Code**, and get paid without
having to trust each other.

Chat apps are where creators talk. Troupe is where they make the deal, do the work and get paid:

- **Terms before work.** Deliverables, dates and the revenue split are negotiated and frozen
  into an agreement before anything starts.
- **Bring your own agent.** Each creator connects their own Claude Code once from the terminal.
  It works on their tasks through Troupe's MCP tools, while their footage stays on their own
  computer. Troupe never touches anyone's Claude credentials.
- **Money by rules.** Stripe Connect splits every sale automatically; shared costs are collected
  only after unanimous approval and are released or refunded by rules, never by a person.
- **Proof of delivery.** Work is checked against what was agreed: rule checks and teammates'
  agents first, then owners approve.
- **Attribution.** Every lead, RSVP and sale is credited to the creator who brought it.

### Goals

- Production-grade from the start: strict layers, real transactions, idempotent webhooks and
  jobs, problem+json errors, and tests at every layer.
- Safe by default: agents can never approve, pay, or change members, terms or reviews; secrets
  never leave configuration; Stripe runs in test mode only.
- Easy for Jainder's React UI to consume: an OpenAPI contract and a generated typed client.

### Non-goals

- Editing video. Creators' own Claude Code edits footage locally (ffmpeg and friends); Troupe
  has no editor and no footage library.
- Hosting creators' agents. Troupe exposes tools; the agent runs on the creator's machine.

## 2. System context

```mermaid
flowchart LR
  subgraph creators[Creators]
    web[Browser: Troupe web app]
    cc[Terminal: their own Claude Code]
  end
  web -- HTTPS + Clerk session --> api
  cc -- MCP over HTTP + personal access token --> api
  subgraph troupe[Troupe backend]
    api[API process: HTTP + MCP]
    worker[Worker process: jobs]
    db[(Postgres)]
  end
  api --> db
  worker --> db
  clerk[Clerk] -- webhooks --> api
  stripe[Stripe Connect, test mode] -- webhooks --> api
  worker --> stripe
  worker --> email[Email provider]
```

## 3. Layers (#2)

The backend in `apps/api/src` is split into layers. Dependencies point inwards only.

```mermaid
flowchart TB
  subgraph outer[Controllers]
    http[http/ — Hono routes]
    mcp[mcp/ — MCP tools]
    jobs[jobs/ — background handlers]
  end
  services[services/ — use cases, permissions, units of work]
  repos[repositories/ — interfaces + memory/ versions]
  ports[ports/ — Clock, IdGenerator, payments, email, storage ...]
  domain[domain/ — entities, rules, errors, money]
  infra[infra/ — Postgres, Stripe, Clerk, email, storage adapters]
  root[container.ts — composition root]

  http --> services
  mcp --> services
  jobs --> services
  services --> repos
  services --> ports
  repos --> domain
  ports --> domain
  services --> domain
  infra -. implements .-> ports
  infra -. implements .-> repos
  root --> infra
  root --> outer
```

| Layer                        | May import                                    | Must never import                                   |
| ---------------------------- | --------------------------------------------- | --------------------------------------------------- |
| `domain/`                    | `domain/` only (no npm packages, no builtins) | everything else                                     |
| `ports/`                     | `domain/`                                     | everything else                                     |
| `repositories/`              | `domain/`, `ports/`                           | services, controllers, jobs, infra, config          |
| `services/`                  | `domain/`, `ports/`, `repositories/`          | `infra/`, `http/`, `mcp/`, `jobs/`, memory repos    |
| `http/`, `mcp/`              | `services/`, `domain/`, `ports/`, `config/`   | `repositories/`, `infra/`, `jobs/`                  |
| `jobs/`                      | `services/`, `domain/`, `ports/`              | `repositories/`, `infra/`, `http/`, `mcp/`          |
| `config/`                    | `domain/`                                     | every other layer                                   |
| `infra/`                     | anything it implements                        | (only the composition root and tests may import it) |
| `container.ts`, entry points | everything                                    | —                                                   |

The rules live in `apps/api/.dependency-cruiser.cjs` and run as `node --run arch` inside
`verify`. `test/architecture.test.ts` proves they fail on a fixture with forbidden imports.
Tests (`*.test.ts`, `src/testing/`) are exempt and may import anything; production code may
never import them or any dev dependency.

## 4. Shared kernel (#2)

### Errors

Services throw `DomainError` subclasses. Controllers translate them; nothing else decides what an
error means.

| Error                | Kind                  | HTTP |
| -------------------- | --------------------- | ---- |
| `NotFound`           | `not_found`           | 404  |
| `Forbidden`          | `forbidden`           | 403  |
| `Unauthenticated`    | `unauthenticated`     | 401  |
| `Validation`         | `validation`          | 422  |
| `Conflict`           | `conflict`            | 409  |
| `InvalidState`       | `invalid_state`       | 409  |
| `PreconditionFailed` | `precondition_failed` | 412  |
| `RateLimited`        | `rate_limited`        | 429  |
| `Quota`              | `quota`               | 429  |
| `ExternalService`    | `external_service`    | 502  |

Every error has a stable `code` (for example `project_not_found`); `Validation` carries field
errors addressed by path (for example `shares.2.bps`).

### Money and splits

- `Money` is an integer number of **cents** plus a lowercase currency (`usd`, `cad`, `eur`, `gbp`,
  `aud`). Floats never hold money. See ADR-0002.
- A `Split` is a list of shares in **basis points** (10,000 = 100%) with unique keys that add up
  to exactly 10,000.
- `allocate(amountCents, split)` is the single allocation function, used for revenue splits,
  refunds and shared costs. It uses the largest remainder method: whole cents first, then the
  leftover cents to the largest remainders, ties broken by split order. The amounts always add
  up to exactly the input; a refund (negative amount) is the mirror image of the sale, so a full
  refund cancels the original allocation cent for cent. Property tests (fast-check) check these
  guarantees on random splits and amounts.

### Time and ids

- Services never call `new Date()`; they ask the `Clock` port. Tests use `FixedClock`.
- Ids are UUIDv7 (RFC 9562): time-ordered, so they sort in creation order as strings and as
  Postgres `uuid` values. The generator is monotonic within a process. Tests use
  `SequentialIds`.

### Pagination

Lists return `{ items, nextCursor }`. Cursors are opaque base64url strings holding the sort key
values of the last item; repositories fetch `limit + 1` rows to know whether another page exists.

## 5. HTTP API (#3)

`createApp(deps)` in `src/http/app.ts` builds the Hono app with no side effects, so tests call
`app.request()` without a socket. Every route is declared with `createRoute` and zod schemas, which
gives request validation, the OpenAPI 3.1 document and the typed client from one source.

### Request lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant W as Web app (typed client)
  participant M as Middleware
  participant R as Route (controller)
  participant S as Service
  W->>M: request + Bearer token + X-Request-Id?
  M->>M: request id, child logger, access log (no query string)
  M->>M: secure headers, CORS (configured origins only)
  M->>M: body limit (413), rate limit per client (429 + Retry-After)
  M->>R: matched route
  R->>R: zod validates path, query, headers, body (400 + field paths)
  R->>S: typed input
  S-->>R: result, or throws DomainError
  R-->>W: JSON, or problem+json mapped from the error kind
```

### Errors on the wire

Every failure is `application/problem+json` (RFC 9457):

```json
{
  "type": "urn:troupe:problem:not_found",
  "title": "Not found",
  "status": 404,
  "detail": "Project not found",
  "code": "project_not_found",
  "requestId": "0194d2c1-...",
  "errors": [{ "path": "body.shares.0.bps", "message": "..." }]
}
```

- `type` is a URN so it never depends on where the API is hosted; clients switch on `code`.
- Request-shape problems (wrong types, missing fields, malformed JSON) are **400**; broken domain
  rules (`Validation`) are **422**. Field paths start with `body`, `query`, `path` or `header`.
- `429` responses carry `Retry-After`; every rate-limited route sends `RateLimit-Limit`,
  `RateLimit-Remaining` and `RateLimit-Reset`.
- Unexpected errors are **500** `internal_error`: the body never holds a message or stack; the
  log line does, under the same request id.

### Rate limits

`RateLimitStore` is a port. The in-memory store counts fixed windows per key; a Postgres store
replaces it in #6 so limits hold across instances. The client address comes from the socket, or
from the first `X-Forwarded-For` hop only when `trustProxy` is set.

### OpenAPI and the typed client

- The spec is served at `/api/openapi.json` and rendered by Scalar at `/api/docs`.
- `node --run gen` writes `apps/api/openapi.json` and `packages/client/src/schema.d.ts`.
  `verify` (and CI) runs `openapi:check`, which fails when either file is stale.
- `packages/client` wraps `openapi-fetch`: `createTroupeClient({ baseUrl, getToken })` sends the
  Clerk session token as a Bearer header, and every path, body and response is type-checked.

## 6. Configuration and composition root (#4)

### Configuration

All configuration comes from environment variables, validated once at startup by
`apps/api/src/config/env.ts`: one zod schema per variable, then rules that involve several
variables. Every problem is reported at once, by variable name, and values are never printed:

```text
Invalid configuration. Fix these environment variables:
  - PORT: must be a whole number
  - STRIPE_SECRET_KEY: must be a Stripe test-mode secret key (sk_test_…); live and restricted keys are refused in every environment
  - AUTH_MODE: dev is refused in production: it skips real sign-in
```

- Blank values count as unset. `.env.example` documents every variable; a test fails when one is
  missing or when the example itself does not load.
- Drivers default from what is set: `DATABASE_URL` means Postgres, `S3_BUCKET` means S3.
- Secrets (keys, webhook secrets, connection strings) are wrapped in `Secret`, which prints as
  `[redacted]` through `String`, JSON and `util.inspect`. Only the composition root calls
  `reveal()`, where a value is handed to a client library.

| Production guard                                           | Why                                        |
| ---------------------------------------------------------- | ------------------------------------------ |
| `AUTH_MODE=dev` is refused                                 | It skips real sign-in.                     |
| `DATA_DRIVER=memory` is refused                            | Data would be lost on restart.             |
| `STORAGE_DRIVER=local` is refused                          | The disk is wiped on redeploy.             |
| `EMAIL_FROM` on a real domain, plus `RESEND_API_KEY`       | Mail must come from a verified sender.     |
| `WEB_ORIGIN` and `PUBLIC_API_URL` are required, https      | CORS and links must point at the real app. |
| `STRIPE_SECRET_KEY` must start with `sk_test_`, **always** | Troupe never touches live money.           |

Resend refuses senders on unverified domains, so a production `EMAIL_FROM` must be on a domain
verified there; config rejects local and example domains outright.

### Composition root

`src/container.ts` is the only module that chooses implementations.
`createContainer(config, overrides)` returns the config, clock, ids, logger, readiness service and
the HTTP app, plus `close()`. Adapters added later register a readiness check and a cleanup
function there. `main.ts` (HTTP server) and `worker.ts` (jobs, #7) load the config, build the
container and run.

### Logging

pino writes one JSON line per entry. The adapter redacts sensitive keys at any depth, in fields
and in child-logger bindings: authorization headers, cookies, tokens, secrets, API keys,
passwords, signatures and database URLs. Numbers are kept, so `inputTokens: 120` still shows. A
test logs real-looking secrets and checks none reach the output.

### Health and shutdown

- `GET /healthz` is liveness: 200 while the process can serve requests, no dependency checks.
- `GET /readyz` runs every registered check in parallel, 2 seconds each. It answers 503 with the
  failing check names (never the error) when a check fails, and from the moment shutdown starts.
- Both live outside `/api`, so probes skip CORS and rate limits, and both send
  `Cache-Control: no-store`.

```mermaid
sequenceDiagram
  participant P as Platform
  participant M as main.ts
  participant S as HTTP server
  participant C as Container
  P->>M: SIGTERM
  M->>C: readiness = shutting_down (/readyz answers 503)
  M->>S: shutdown()
  S->>S: stop accepting connections, close idle keep-alive sockets
  S->>S: in-flight requests finish, with Connection: close
  S-->>M: closed (or forced after SHUTDOWN_TIMEOUT_MS)
  M->>C: close() releases pools and queues
  M->>P: exit 0
```

A second signal exits immediately. `test/main.e2e.test.ts` starts the real entry point, calls it,
sends SIGTERM and expects exit 0; it also starts it with bad settings and checks that the problem
list names the variables without printing their values.

## 7. Persistence (#5)

Repository interfaces live in `src/repositories/`. Each has a memory version in
`src/repositories/memory/` (tests and `DATA_DRIVER=memory`) and a Postgres version in
`src/infra/db/` (Drizzle ORM with the `pg` driver). The composition root picks one set.

```mermaid
flowchart LR
  S[Service] -->|uow.run| U{UnitOfWork}
  U -->|memory| MU[MemoryUnitOfWork: one unit at a time, snapshot and restore]
  U -->|postgres| PU[PostgresUnitOfWork: transaction in AsyncLocalStorage, retries]
  S --> R[Repository interface]
  R --> MR[Memory repository: MemoryStore tables]
  R --> PR[Postgres repository: uow.executor]
  PU -. current transaction .-> PR
```

### Units of work

| Behaviour      | Memory                                   | Postgres                                   |
| -------------- | ---------------------------------------- | ------------------------------------------ |
| Atomicity      | snapshot before, restore on throw        | one database transaction                   |
| Concurrency    | units run one at a time                  | read committed by default, row locks       |
| `getForUpdate` | inside a unit only; the unit is the lock | `select … for update` inside a unit only   |
| Nested `run`   | joins the outer unit                     | joins the outer transaction (no savepoint) |
| Conflicts      | cannot happen                            | 40001 and 40P01 retried, up to 5 attempts  |
| Rows           | plain data, copied in and out            | rows                                       |

Rules:

- Only database work runs inside `uow.run`, because a retry runs it again. Stripe, email and
  storage calls happen in jobs or after the unit returns.
- A decision that reads and then writes a row loads it with `getForUpdate`. Calling it outside a
  unit throws `UnitOfWorkRequiredError` in both versions.
- Unique violations (23505) become `Conflict`, so services see the same error from both versions.

### Contract tests

Every repository has one contract suite (`test/persistence/*.contract.ts`), and both versions
must pass it. The memory version runs in the normal test run. The Postgres version runs in
`node --run test:pg` and in the `postgres` CI job:

1. A global setup starts one Postgres 16 container with Testcontainers, or uses
   `TEST_DATABASE_URL`.
2. It builds a template database: every migration, plus test-only fixture tables.
3. Each test file clones its own database from the template (`useTestDatabase()`) and drops it
   at the end, so files run in parallel without sharing rows.

The Postgres suites also prove what memory cannot: a forced serialization failure is retried and
succeeds, deadlock victims are retried, and concurrent `getForUpdate` increments are never lost.

### Migrations

- `node --run db:generate` diffs `src/infra/db/schema` against `apps/api/drizzle` and writes the
  next SQL migration. Migrations are reviewed like code.
- The server applies pending migrations before it listens. It uses `DATABASE_URL_DIRECT` and a
  Postgres advisory lock, so instances starting together migrate once. A failure stops the
  process. `node --run db:migrate` does the same by hand.
- `docker compose up -d` starts a local Postgres 16 for development.

## 8. Conventions

- TypeScript `~6.0` strict ESM (`nodenext`), with `noUncheckedIndexedAccess`.
- Tests sit next to the code (`*.test.ts`); cross-cutting tests live in `apps/api/test/`.
  Coverage must stay at or above 90% lines for `domain/` and `services/`, and 80% overall.
- One issue → one `feat/<n>-slug` branch → one pull request with a commit per layer → squash
  merge. See `CONTRIBUTING.md`.

## 9. Decision records

| ADR                                                       | Decision                        |
| --------------------------------------------------------- | ------------------------------- |
| [0001](adr/0001-layered-architecture.md)                  | Layered architecture            |
| [0002](adr/0002-money-in-cents-splits-in-basis-points.md) | Money in cents, splits in bps   |
| [0003](adr/0003-unit-of-work-and-repository-contracts.md) | Unit of work and contract tests |
