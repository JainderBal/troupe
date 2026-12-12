# Troupe design

This document explains how Troupe's backend is built and why. It grows with every pull request;
each section names the issue that introduced it.

## 1. What Troupe is

Troupe helps small creators make one ambitious project together. An organizer pitches it on their
own channels, anyone can apply for a role, the team agrees the terms, fans back it, and whatever
money it makes is split without anyone having to trust anyone. The direction, and why, is in
[direction.md](direction.md).

Chat apps are where creators talk. Troupe is where a team forms around a project, makes the deal,
does the work and gets paid:

- **A pitch, then a team.** An unlisted project page with a pitch video and open roles that say
  what they pay. Anyone applies, with their own video, and the organizer picks.
- **Terms before work.** Each member's pay, the deliverables, the dates and the revenue sources
  are negotiated and frozen into an agreement before anything starts.
- **Bring your own agent.** Each member can connect their own Claude Code once from the
  terminal. It works through Troupe's MCP tools, while their footage stays on their own
  computer. Troupe runs no AI of its own and never touches anyone's Claude credentials.
- **Money by rules.** Fans back a project all-or-nothing, and Stripe Connect pays each member's
  cut when it ships. Every money move needs every member's approval, given by hand; shared
  costs are released or refunded by rules, never by a person.
- **Proof of delivery.** Work is checked against what was agreed: rule checks and teammates'
  agents first, then people approve.
- **Attribution.** Every applicant, backer and sale is credited to the member whose link brought
  them.

### Goals

- Production-grade from the start: strict layers, real transactions, idempotent webhooks and
  jobs, problem+json errors, and tests at every layer.
- Safe by default: agents can never approve, pay, or change members, terms or reviews; secrets
  never leave configuration; Stripe runs in test mode only.
- Easy for Jainder's React UI to consume: an OpenAPI contract and a generated typed client.

### Non-goals

- Editing or hosting video. Members' own Claude Code edits footage locally (ffmpeg and
  friends); Troupe has no editor and no footage library, and stores links to videos, never the
  videos.
- Hosting members' agents, or paying for AI. Troupe exposes tools; the agent runs on the
  member's machine on their own Claude plan.
- A public marketplace. v1 has no directory, feed or search of projects or people.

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
  web -- signed upload and download URLs --> bucket[(Object storage: R2 or S3)]
  api -- checks uploads, signs URLs --> bucket
  worker -- deletes what went --> bucket
  clerk[Clerk] -- webhooks --> api
  stripe[Stripe Connect, test mode] -- webhooks --> api
  worker --> stripe
  worker --> email[Email provider]
  api -.->|"optional: traces, metrics, errors"| obs[OTLP backend, Sentry]
  worker -.-> obs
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
| `http/`                      | `services/`, `domain/`, `ports/`, `config/`   | `repositories/`, `infra/`, `jobs/`, `mcp/`          |
| `mcp/`                       | `services/`, `domain/`                        | everything else                                     |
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
| `Gone`               | `gone`                | 410  |
| `PreconditionFailed` | `precondition_failed` | 412  |
| `RateLimited`        | `rate_limited`        | 429  |
| `Quota`              | `quota`               | 429  |
| `ExternalService`    | `external_service`    | 502  |
| `Unavailable`        | `unavailable`         | 503  |

Every error has a stable `code` (for example `project_not_found`); `Validation` carries field
errors addressed by path (for example `shares.2.bps`). `ExternalService` means a dependency failed
and a retry may work; `Unavailable` means this server is not set up for the request, such as an
upload without file storage (§26), so retrying will not help until its operator sets it up.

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
  M->>M: secure headers (HSTS, CSP), CORS (configured origins only)
  M->>M: time limit (504 after REQUEST_TIMEOUT_MS)
  M->>M: body limit (413), rate limit per client (429 + Retry-After)
  M->>M: authenticate: Bearer token to actor (§12)
  M->>M: under /api/v1, outside public paths: no actor is a 401
  M->>M: POST + Idempotency-Key: replay the stored response, or claim the key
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
- A request still running after `REQUEST_TIMEOUT_MS` is **504** `request_timeout`. What it started
  may still finish, so a write sent with an `Idempotency-Key` is safe to send again (§60).

### Rate limits

Every `/api` request counts against a fixed window per client (see §8 for where the counters
live). The client address is the socket's unless `TRUST_PROXY` counts the proxies in front of the
API. Each of them appends the address it was called from to `X-Forwarded-For`, so the client is
that many entries from the right, or the leftmost when there are fewer. Entries further left are
the client's to write and never count: some hosts, Render among them, keep a header the client
sent and append to it, so trusting its first entry would let anyone choose the address their
requests count against. At debug level each request logs the header and the address taken from
it, to count a new host's proxies.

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

| Production guard                                                  | Why                                                             |
| ----------------------------------------------------------------- | --------------------------------------------------------------- |
| `AUTH_MODE=dev` is refused                                        | It skips real sign-in.                                          |
| `DATA_DRIVER=memory` is refused                                   | Data would be lost on restart.                                  |
| `STORAGE_DRIVER=local` is refused                                 | The disk is wiped on redeploy.                                  |
| `EMAIL_MODE=log` is refused                                       | Addresses and links would go to the log.                        |
| `EMAIL_FROM` on a real domain, plus `RESEND_API_KEY`              | Mail must come from a verified sender.                          |
| `WEB_ORIGIN` and `PUBLIC_API_URL` are required, https             | CORS and links must point at the real app.                      |
| `STRIPE_SECRET_KEY` must start with `sk_test_`, **always**        | Troupe never touches live money.                                |
| `AGENT_TOKEN_PEPPER` is required, 32 characters or more           | Agent tokens are hashed with it (§28).                          |
| `OTEL_EXPORTER_OTLP_ENDPOINT` and `SENTRY_DSN`, if set, are https | What they carry must not cross the internet in the clear (§62). |

Resend refuses senders on unverified domains, so a production `EMAIL_FROM` must be on a domain
verified there; config rejects local and example domains outright.

A deployment may turn email and file storage off on purpose until a sending domain and a bucket
are set up: `EMAIL_MODE=disabled` and `STORAGE_DRIVER=none` stand in for the email and storage
guards above. The API logs a warning at start for each feature turned off; the worker does not
repeat it (§34).

### Composition root

`src/container.ts` is the only module that chooses implementations.
`createContainer(config, overrides)` returns the config, clock, ids, logger, readiness service,
job queue and the HTTP app, plus `start()` and `close()`. Adapters register a readiness check and
a cleanup function there; cleanups run in reverse order, so the job queue stops before the pool
closes. `main.ts` (HTTP server) and `worker.ts` (jobs, §9) load the config, build the container
with their role (`api` or `worker`), call `start()` and run.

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
  M->>C: end realtime streams (closed: shutdown, §25)
  M->>S: shutdown()
  S->>S: stop accepting connections, close idle keep-alive sockets
  S->>S: in-flight requests finish, with Connection: close
  S->>S: after 1 s, close connections that never sent a request
  S-->>M: closed (or forced after SHUTDOWN_TIMEOUT_MS)
  M->>C: close() releases pools and queues
  M->>P: exit 0
```

Browsers open connections ahead of need. Node keeps such a connection while it waits for a first
request, so the server gives it a second to send one, then closes it; otherwise every shutdown
would wait for its timeout.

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
  U -->|postgres| PU[PostgresUnitOfWork: one connection per unit, AsyncLocalStorage, retries]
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
| `afterCommit`  | runs before the next unit starts         | runs after `commit`, before `run` returns  |
| Jobs enqueued  | added to the queue when the unit commits | inserted in the unit's transaction         |

Rules:

- Only database work runs inside `uow.run`, because a retry runs it again. Stripe, email and
  storage calls happen in jobs or after the unit returns.
- A decision that reads and then writes a row loads it with `getForUpdate`. Calling it outside a
  unit throws `UnitOfWorkRequiredError` in both versions.
- Unique violations (23505) become `Conflict`, so services see the same error from both versions.
- `afterCommit(callback)` runs a quick, synchronous callback once the outermost unit has
  committed. A rollback drops it, and so does an attempt that is retried; outside a unit it runs
  at once. A callback that throws is logged (`after-commit callback failed`).
- The Postgres unit checks out one pooled connection, runs `begin isolation level …` on it and
  builds a Drizzle instance over it for `executor()`. `currentClient()` hands the same connection
  to SQL that does not go through Drizzle: pg-boss inserts jobs on it (§9). A connection that
  drops mid-unit, or cannot even roll back, is closed instead of going back to the pool.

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
  process. `node --run db:migrate` does the same by hand. `test/migrate-at-start.pg.test.ts`
  starts two API processes at once on an empty database: both migrate before they listen, one
  applies every migration while the other waits on the lock and applies none, and each migration
  is recorded once.
- `docker compose up -d` starts a local Postgres 16 for development.

## 8. Request safety (#6)

Three everyday accidents, handled once for every feature:

| Accident                                         | Guard                    | Answer                                       |
| ------------------------------------------------ | ------------------------ | -------------------------------------------- |
| Two people edit the same task                    | `version` and `If-Match` | **412** `stale_version` with the current one |
| A submit is double-clicked, or a call is retried | `Idempotency-Key`        | the first response, replayed                 |
| A public form is flooded                         | rate limits in Postgres  | **429** with `Retry-After`                   |

### Optimistic concurrency

- Every resource that several people edit has a `version`: 1 when created, one more with every
  change. Tables use `versionColumn()`; JSON bodies include `version`.
- Responses send it as a strong ETag (`ETag: "3"`). A change sends it back in `If-Match`. Routes
  declare `IfMatchHeaderSchema`, so the typed client requires the header and a missing or
  malformed value is a 400 before the handler runs. `W/"3"` is accepted, because proxies weaken
  ETags when they compress; `*` is refused, because a change must name the version it saw.
- The service loads the row with `getForUpdate`, calls `assertVersion(row.version, expected,
'task')` and saves `nextVersion`. A stale version throws `PreconditionFailed`: **412** with
  `details.currentVersion`, so the web app can say that someone else changed it and reload.
- MCP tools (#27) take the same version as an argument. The rule lives in the service, not in
  HTTP.
- The sample repository contract runs six concurrent edits of one version, against memory and
  Postgres: exactly one wins and five get 412.

### Idempotency keys

```mermaid
sequenceDiagram
  participant C as Client
  participant I as Idempotency middleware
  participant S as IdempotencyStore
  participant R as Route and service
  C->>I: POST with Idempotency-Key
  I->>S: claim(scope, key, fingerprint)
  alt claimed
    I->>R: run
    R-->>I: response
    I->>S: 2xx: complete(response), otherwise release
    I-->>C: response
  else completed earlier
    I-->>C: stored response, Idempotent-Replayed: true
  else still running
    I-->>C: 409 idempotency_key_in_use, Retry-After: 1
  else used for another request
    I-->>C: 422 idempotency_key_reused
  end
```

- It applies to POST requests under `/api` that carry the header: 1 to 255 visible ASCII
  characters, normally a fresh UUID per user action. Other requests are untouched.
- A key belongs to a scope: `user:<id>` for a signed-in caller (§12), otherwise
  `ip:<address>`. A request refused at sign-in never claims a key. The fingerprint is a SHA-256 of the method, path, query and body.
- Only 2xx responses are stored (status, body, `content-type`, `location`, `etag`), for 24
  hours. Any other response releases the key: the unit of work rolled back, so nothing happened
  and a retry runs again.
- A 2xx response marked `Cache-Control: no-store` shows a secret once, such as a new agent
  token (§28). Only its status is kept, never its body: a retry gets 409
  `idempotency_response_not_kept` (with `Idempotent-Replayed: true`), so the request neither runs
  twice nor shows the secret again.
- A claim holds its key for a 60-second lease. If the process dies mid-request, a retry of the
  same request takes the key over once the lease ends. Only the claim that holds a key can
  complete or release it.
- If the store fails after the route ran, the failure is logged and the response is sent
  unchanged.
- In Postgres, `idempotency_keys` has the primary key `(scope, key)`. A claim is one
  `insert … on conflict do update … where`, which inserts the key or takes over an expired or
  abandoned row atomically. The store queries through the pool, never the request's transaction.

The response is stored after the route's transaction commits. If the process dies between the
two, a retry after the lease runs the request again; [ADR 0004](adr/0004-idempotency-keys.md)
explains why that window is accepted.

### Rate limits in Postgres

- `RateLimitStore` has a memory version (one process) and a Postgres version
  (`rate_limit_counters`: one row per key and fixed window, one upsert per hit). With
  `DATA_DRIVER=postgres`, which production requires, every instance counts in the same rows.
- Keys are `<limit>:<caller>`, for example `global:ip:203.0.113.7`. The global limit is
  `RATE_LIMIT_PER_MINUTE` per client; features add their own, such as the project page
  (`page:ip:<address>`, §37), and `/mcp` counts each agent token apart (`agent:token:<id>`, §29).
- If the store fails, the request is let through and a warning is logged: a counter outage must
  not take the API down.
- Ended windows and expired keys are deleted by the `maintenance.purge-expired` job every 10
  minutes (§9).

`test/request-safety.pg.test.ts` runs two app instances, each with its own container and pool,
against one database: the rate limit holds across them, a create retried on the other instance
is replayed, and six concurrent duplicates spread over both run once.

## 9. Background jobs (#7)

Work that should not hold up a request, or that runs on a schedule, is a job: sending email,
following up on webhooks, daily briefs, reminders, clean-up. Jobs live in Postgres through
[pg-boss](https://github.com/timgit/pg-boss), so there is no Redis to run and a job survives
restarts and deploys. [ADR 0005](adr/0005-jobs-in-postgres.md) explains the choice.

```mermaid
flowchart LR
  api[API process] -- enqueue --> boss[(pgboss schema)]
  boss -- claim --> worker[Worker process]
  worker -- services --> db[(app tables)]
  worker -- "cron (UTC)" --> boss
```

### Defining a job

- A job is a `defineJob({...})` in `src/jobs/`, listed in `JOBS` (`src/jobs/index.ts`). It has a
  name (`maintenance.purge-expired`), attempts, a first retry delay, a timeout, an optional batch
  size, a zod payload schema, an optional cron expression (UTC) and `run(payload, job, services)`.
- Each job name is its own pg-boss queue with those settings. Retries back off exponentially
  (pg-boss adds jitter). An attempt that outlives its timeout counts as failed and is retried.
- A worker claims a queue's `batchSize` jobs at once (default 1), then waits for its next poll
  (every 2 seconds), unless the claim came back full: then it claims again at once (pg-boss's
  `burstWhenBatchFull`), so a backlog drains at the speed of the handler. A batch's jobs run one
  after another, each with its own result, so one that fails is retried alone; together they must
  finish within the timeout. Event deliveries take batches of 10, every other job batches of one,
  which pg-boss claims one per poll (#113).
- `run` calls services only (the layer rules forbid repositories and infra in `jobs/`) and must
  be safe to run twice: an attempt can finish its work and then fail to report it.
- Payloads carry ids, never secrets or whole records. A payload that fails its schema throws
  `UnrecoverableJobError`, which fails the job at once; the message names the fields, not their
  values. A handler throws the same error when no retry can help.
- `enqueue(name, payload, { key })` dedupes: the key becomes the job id (a version-5-layout UUID
  of queue and key), so a duplicate is refused by the primary key while the job waits, runs, or
  is kept (7 days after it finishes). `startAfter` delays a job.
- A job enqueued inside a unit of work commits with it. pg-boss inserts the job on the unit's
  connection (its `db` option), so workers see it only after the commit, and never after a
  rollback. The memory queue adds the job in an `afterCommit` callback. Outside a unit, `enqueue`
  inserts at once. [ADR 0007](adr/0007-transactional-job-enqueue.md) explains the choice.

### Processes

| Data     | API process                                       | Worker process                          |
| -------- | ------------------------------------------------- | --------------------------------------- |
| Postgres | Enqueues only                                     | Runs jobs, fires schedules, maintenance |
| Memory   | Enqueues and runs jobs on a 1-second timer itself | Logs that it is not needed, exits 0     |

With `RUN_WORKER=true`, the API process does the worker's part too, with Postgres: it registers
every job and schedule when it starts and logs `jobs run in this process` with their names. It
is for hosts with no worker service, such as Render's free plan (§34). Without it, run
`worker.ts` next to the API.

- `worker.ts` runs migrations (under the same advisory lock as the API), starts the queue,
  registers every job and its schedule, and logs `worker started`. On SIGTERM it stops taking
  jobs, waits up to 30 seconds for running ones, closes the pools and exits 0. A second signal
  exits 1.
- Every failed attempt is logged with the job name, job id and attempt number: a warning while
  retries remain, an error when the job has failed for good.
- The memory queue records schedules but never fires them (there is no cron in memory); tests
  call `drain()` and move a `FixedClock` to make retries due.

### Jobs so far

| Job                         | Schedule      | What it does                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maintenance.purge-expired` | every 10 min. | Deletes expired idempotency keys, ended rate-limit windows, events relayed (and processed records made), emails queued and webhook deliveries marked over 30 days ago, expired stream tickets, notifications over 90 days old (§27), agent tokens revoked or expired over 30 days ago (§28), agents' tool calls over 90 days old (§29), and page visitors after their hour and visit salts after their day (§37) |
| `email.send`                | on demand     | Sends one queued email (§11)                                                                                                                                                                                                                                                                                                                                                                                     |
| `invitations.expire`        | every 15 min. | Marks open invitations past their expiry as expired, 500 at a time, and tells the owners (§17)                                                                                                                                                                                                                                                                                                                   |
| `assets.clean-up`           | every 15 min. | Removes uploads nobody completed in time and application files that went in no application within a day (§38), then deletes from storage the objects of files that went (§26)                                                                                                                                                                                                                                    |
| `brief.sweep`               | every 15 min. | Enqueues the daily brief of each project in its morning that has none for its day yet (§33)                                                                                                                                                                                                                                                                                                                      |
| `brief.write`               | on demand     | Writes one brief and posts it in its project's channel (§33)                                                                                                                                                                                                                                                                                                                                                     |
| `release.remind`            | every 15 min. | Reminds the members of each project on its release day, from 9:00 there, who haven't marked their part posted (§42)                                                                                                                                                                                                                                                                                              |
| `events.<consumer>`         | on events     | Delivers one domain event to one consumer (§10)                                                                                                                                                                                                                                                                                                                                                                  |

`src/infra/db/job-queue.pg.test.ts` runs pg-boss against a real database: a job enqueued by an API
instance runs on a worker instance, a key runs once, a failing job is retried then failed, an
unrecoverable one fails at once, a backlog is claimed in batches back to back, a job that fails in
a batch is retried alone, `startAfter` holds, schedules are stored in UTC, and `stop()` waits for
a running job. `test/worker.pg.test.ts` starts the real worker process, checks its
jobs and schedules and sends SIGTERM.

## 10. Domain events and the outbox (#8)

Features react to each other through domain events: the activity feed, realtime updates and
notifications all follow what happened in a project. An event must reach them only if its change
committed, never twice in effect, and only for the people allowed to see it.

### Events

- A `DomainEvent` has an id, a type (`task.created`), the project (or none), the actor and how
  they acted (`via`), an audience, a small payload of ids and facts (never secrets), and the
  time.
- `via` is `web` or `claude_code` for a request: services pass their `Actor` as the event's actor.
  Jobs and webhooks pass `systemActor(userId)`, the person Troupe acted for, with `via: system`:
  the inviter of an invitation that expired, the owner of an account that was deleted.
- The audience is every member of the project, its owners only, or named users (a member's own
  lane, §23). `canSee(event, viewer)` decides; every consumer filters with it.
- Services record events with `EventRecorder.record(...)` inside their unit of work. The events
  are appended to the outbox in the same transaction as the change, so a rolled-back change
  leaves no event behind.

### Streams and numbering

Each event is numbered in its streams: `project:<id>` when it has a project, and `user:<id>` for
each named user. Numbers start at 1 and have no gaps, and a reader that saw number N never finds
a new event numbered below N later. That is what lets a realtime client (#23) resume from the
last number it saw.

Numbers are given out by the relay, not at insert time, because insert order is not commit
order: a unit can insert first and commit last.
[ADR 0006](adr/0006-outbox-numbering-at-relay-time.md) explains the choice.

```mermaid
sequenceDiagram
  participant S as Service (API)
  participant DB as Postgres
  participant L as Listener (worker)
  participant R as Relay (worker)
  participant Q as pg-boss
  participant C as Consumer job
  S->>DB: unit of work: change + insert outbox_events + pg_notify(ids)
  DB-->>L: NOTIFY, sent only on commit
  L->>R: wake (else it polls every 5 s)
  R->>DB: advisory lock, read unrelayed events in insert order, number them per stream
  R->>Q: one job per interested consumer, key = event id
  R->>DB: mark events relayed
  Q->>C: run events.<consumer> with { eventId }
  C->>DB: unit of work: record (consumer, event) as processed + the consumer's writes
  Note over C,DB: A redelivery finds the record and does nothing
```

- **Numbering.** A pass takes a transaction-level advisory lock, so relays on several workers
  take turns. Under read committed it then sees every event committed so far, and numbers the
  ones without numbers in insert order. A stream counter row (`outbox_streams`) gives the next
  number. It is updated in the same transaction, so a failed pass gives no numbers away.
- **Delivery.** Each consumer has its own queue, `events.<name>`, so one that fails or falls
  behind holds up no other. It takes its jobs ten at a time (§9), so a burst of events is worked
  through at once, not one event per poll. The job payload is the event id only. If a pass dies after numbering,
  the next pass finds the same events: they keep their numbers, and the job keys refuse
  duplicates.
- **Exactly-once effects.** `EventConsumption.consume` runs the consumer in one unit of work that
  first inserts `(consumer, event id)` into `processed_events`. The consumer's writes and that
  row commit together. Overlapping deliveries wait on the primary key, and all but one find the
  row and skip. Consumers do database work only; anything external goes to a job of its own.
- **Realtime hints.** Once a pass has numbered events, the relay tells the realtime hub which
  streams moved (§25), before it enqueues any job. A hint that fails is logged and the pass goes
  on.
- **Where it runs.** The relay runs where jobs run (§9): in the worker with Postgres, and in the
  API with memory data, where every append wakes it. Memory units run one at a time, so the
  relay's unit starts only after the appending unit has committed or rolled back.
- **Retention.** Relayed events and processed records are deleted after 30 days. Stream counters
  stay, so numbers never repeat.

Consumers so far: `memberships` (#14) ends a deleted user's memberships (§16), `activity` (#18)
builds each project's feed (§20), `notifications` (#25) tells people what needs them (§27), and
`agent-tokens` (#26) ends the tokens of someone who left a project or deleted their account
(§28).
Realtime (#23) has none: its streams read the outbox directly, woken by the relay's hints (§25),
so an update waits for no queue.

`test/outbox.pg.test.ts` checks the acceptance criteria against Postgres:

- a rolled-back unit's event is never notified, numbered or delivered
- an event inserted first but committed last gets the later number
- 40 concurrent units on two pools, relayed by two relays at once, leave every stream numbered
  1..n
- a chain of dependent units is numbered in chain order
- three overlapping deliveries apply a side effect once

## 11. Email delivery (#9)

Invitations, RSVPs, lead confirmations and reminders send email. Each email must go out only if
the change that caused it committed, survive a provider outage, never reach an address that
unsubscribed or bounced, and a public form must not be usable to flood someone's inbox.

```mermaid
sequenceDiagram
  participant S as Service (in a unit)
  participant E as EmailService
  participant DB as emails + pgboss.job
  participant W as Worker: email.send
  participant P as Resend
  S->>E: queue({ to, template, data, source })
  E->>DB: suppressed? throttled? (recipient hash)
  E->>DB: insert email (queued) + enqueue job, same transaction
  Note over DB: commit: the job becomes visible
  W->>DB: load the email (outside any unit)
  W->>P: POST /emails, Idempotency-Key = email id
  P-->>W: message id
  W->>DB: sent (content cleared in production)
```

### Queueing

- `EmailService.queue({ to, template, data, source })` runs inside the caller's unit of work
  (`UnitOfWorkRequiredError` outside one). It renders the template, stores the email as
  `queued` and enqueues `email.send` with the email id as its key, all in that unit (§9). A
  rollback leaves neither the email nor the job.
- Templates live in `src/services/email/`, one module per kind of email, each with a subject, a
  plain-text part and an HTML body. `renderEmail` signs the text part and wraps the HTML in one
  shared layout (system fonts, no images, no tracking). The `markup` tag escapes every value
  interpolated into HTML.
- Addresses are compared trimmed and lowercased, by SHA-256 hash (`recipient_hash`); the email
  goes to the address as given.

### Suppression and throttling

- The suppression list (`email_suppressions`, by recipient hash) holds addresses that
  unsubscribed, bounced or complained. `queue` skips them, and the send job checks again in case
  an address was suppressed after its email was queued.
- `source` says who caused an email: `app` (a signed-in user) or `public_form` (an anonymous
  visitor: an RSVP, a lead signup). One address gets at most **5 public-form emails per hour**, a
  sliding window counted from the `emails` table; more are dropped. The count takes a
  transaction-level advisory lock on the recipient first, so two units deciding about the same
  address take turns and cannot both slip under the limit.
- A skip is not an error: `queue` returns `{ queued: false, reason }` and the caller carries on.
  Each skip is logged as `email skipped` with the reason, the template and the first 12 characters
  of the recipient hash, never the address (`warn` for throttling, `info` for suppression).

### Sending

- `email.send` (6 attempts, 30 seconds doubling, 60-second timeout) calls
  `EmailService.deliver`, outside any unit. An email that is missing or no longer `queued` is
  left alone, so a repeated job does nothing.
- `EMAIL_MODE` picks how email goes. With `resend`, the default with a `RESEND_API_KEY` and in
  production, `ResendEmailSender` posts to Resend's API with the email id as the
  `Idempotency-Key`, so a retry after a lost response does not send twice. With `log`, the default
  otherwise and refused in production (§6), `ConsoleEmailSender` writes each email to the log.
- With `disabled`, until a sending domain is verified, nothing is sent: `queue` keeps nothing and
  returns `{ queued: false, reason: 'disabled' }`, and an email queued before is finished as
  `skipped`. Each skip is logged at `info`. Owners then get each invitation's link to pass on
  (§17), and in-app notifications still work (§27).
- Errors are told apart by HTTP status: network failures, 408, 409, 429 and 5xx are retried;
  any other refusal is `EmailRejected`, which marks the email `failed` and fails the job at once.
  A failure on the last attempt also marks it `failed`. Messages carry the status and Resend's
  error name, never its free text, which can quote the address.
- In production a finished email keeps only its metadata: the address, subject and bodies are
  cleared, and `recipient_hash` stays for the throttle. Emails are deleted 30 days after they
  were queued (`maintenance.purge-expired`).

### Development mailbox

Outside production, `GET /api/dev/mailbox` lists the 100 newest emails with their content, and
`DELETE /api/dev/mailbox` empties it. The routes are not registered in production. They appear
in the committed OpenAPI document (tagged Development) so the web app can show a local inbox.

## 12. Authentication (#10)

Clerk owns sign-in: passwords, social logins, email verification and sessions. The web app signs
people in with Clerk's components and sends the session token on every request as
`Authorization: Bearer` (the typed client's `getToken`). Troupe checks the token, then works with
its own user record, so memberships, tasks and money point at an id Troupe controls.

```mermaid
sequenceDiagram
  participant W as Web app
  participant A as authenticate (middleware)
  participant C as ClerkIdentityProvider
  participant I as IdentityService
  participant DB as users
  W->>A: GET /api/v1/me + Bearer session token
  A->>C: verify(headers)
  C->>C: RS256 signature, exp and nbf, azp is a web origin
  C-->>I: Clerk user id
  I->>DB: user by clerk_user_id
  opt first request
    I->>C: fetchUser (Clerk Backend API)
    I->>DB: insert, on conflict (clerk_user_id) do nothing, then select
  end
  I-->>A: actor { userId, via: web }
  A->>A: under /api/v1, outside public paths: no actor is a 401
```

### Checking the session

- `ClerkIdentityProvider` checks tokens with Clerk's SDK (`verifyToken`): an RS256 signature by
  the instance's key, expiry and not-before with 5 seconds of leeway, and `azp` (the origin that
  asked for the token) in `WEB_ORIGIN`. With `CLERK_JWT_KEY` the key is the PEM public key and
  no call to Clerk is needed; without it the SDK fetches Clerk's JWKS with the secret key and
  caches it for an hour. A session with pending tasks (`sts: pending`, such as a password reset
  Clerk requires) counts as signed out, as it does in Clerk's own middleware.
- Only the `Authorization` header is read, never cookies, so a request that another site makes
  the browser send carries no session: there is nothing for cross-site request forgery to ride on.
- Refusals are 401s with `WWW-Authenticate: Bearer realm="troupe"`, plus `error="invalid_token"`
  when a token was sent and refused (RFC 6750):

| Situation                                                    | `code`            |
| ------------------------------------------------------------ | ----------------- |
| No credentials                                               | `unauthenticated` |
| Bad signature, unknown key, other origin, malformed, pending | `session_invalid` |
| Expired: the web app gets a fresh token and retries          | `session_expired` |
| The Troupe account was deleted (§13)                         | `account_deleted` |

- When Clerk itself fails (its keys cannot be fetched, the secret key is refused, the Backend API
  is down), the request fails with a 502 `clerk_unavailable` instead of signing the caller out.
  Public routes keep working: `authenticate` keeps the error, and only routes that need a user
  throw it.

### Users

- `users` has one row per person, keyed by a unique `clerk_user_id`. The first signed-in request
  creates it from Clerk's profile (`GET /v1/users/{id}`): the primary email and whether it is
  verified, a display name (first and last name, else the username, else the part of the email
  before the `@`, else `Creator`; at most 80 characters) and the picture only when one was
  uploaded. The time zone starts as UTC. `GET /api/v1/me` returns the record with its version as
  the ETag.
- Two first requests can race: the insert does nothing on a conflict and both read the one row.
  `user provisioned` is logged once, with the user id and never the address.
- Rows are never deleted. A deleted account is anonymized (§13) and refused at sign-in, so the
  history of the projects it took part in keeps pointing at it.
- Only a verified email can match an email invitation (#15).

### Deny by default

- `authenticate` runs on `/api/*` after the per-address rate limit, so a flood of forged tokens is
  cut off before it costs a check, and before idempotency, so keys belong to the user. Then
  `requireSignIn` refuses every request under `/api/v1` without an actor, except the public paths
  (`/api/v1/meta` and `/api/v1/public/*`). That includes paths no route matches: a stranger gets
  a 401, never a 404 that confirms what exists.
- The OpenAPI document requires `bearerAuth` on every operation, and public ones declare
  `security: []`. A route permission matrix test walks the document: an operation must be
  documented as public exactly when the server lets signed-out callers reach it, and every other
  operation must answer 401 signed out and anything but 401 signed in. Every operation also
  states who may call it in the matrix (§15), so a new route fails the test until it does.
- Handlers get the caller with `actorOf(c)`. Services take the `Actor`: the user id, and `via`
  (`web`, or `claude_code` for calls through MCP from #27).
- The access log line carries the signed-in user's id, and the agent token's for a call from
  Claude Code (§28).
- An agent token (`trp_…`) is no session: `authenticate` refuses it without asking Clerk, with
  401 `agent_token_not_accepted`. Tokens work only at `/mcp` (§28).

### Development sign-in

With `AUTH_MODE=dev` (the default outside production, refused in production) the header
`X-Dev-User: ada` signs a request in as the development user `ada`, created on first use with the
verified address `ada@dev.troupe.localhost`. CORS lets browsers send that header only in this
mode, and tests sign in the same way (`signedInAs('ada')`).

### Telling the web app (#155)

The web app needs only the API's URL. `GET /api/v1/meta`, which is public, says how people sign
in, as `signIn`:

- `{ "mode": "dev" }`: the web app offers a person switcher and sends `X-Dev-User`.
- `{ "mode": "clerk", "publishableKey": "pk_…" }`: the Clerk instance's publishable key, which
  is public by design, for the web app to start Clerk with. The secret key never leaves the API.

The mode can come from `.env` or from the command line, and the web app follows whichever the API
runs with. Both meta and the CORS header list read the HTTP settings' `signIn`, so they never
disagree. Tests: `src/http/app.test.ts` checks meta in both modes, and `src/container.test.ts`
checks that the setting comes from the configuration.

## 13. User lifecycle (#11)

Clerk reports changes to its users through webhooks, which Svix delivers to
`POST /api/webhooks/clerk`: `user.created`, `user.updated` and `user.deleted`. The route is public
(Svix has no session) and sits outside `/api/v1`; nothing in a delivery is trusted until its
signature checks out.

```mermaid
sequenceDiagram
  participant S as Svix, for Clerk
  participant R as POST /api/webhooks/clerk
  participant V as ClerkWebhookReceiver
  participant U as UserSyncService
  participant DB as Postgres, one transaction
  S->>R: svix-id, svix-timestamp, svix-signature + body
  R->>V: receive(headers, the exact bytes)
  V->>V: HMAC-SHA256 with the signing secret, timestamp within 5 minutes
  V-->>U: user changed, user deleted, or another event
  U->>DB: mark (clerk, svix-id) processed, or stop: a repeat
  U->>DB: upsert the profile if Clerk's updated_at is newer, or anonymize
  U->>DB: outbox user.deleted, when a user was anonymized
  R-->>S: 204
```

### Receiving

- The body is read as text and checked with Clerk's SDK (`verifyWebhook`, the Standard Webhooks
  scheme Svix uses): an HMAC-SHA256 of `<svix-id>.<svix-timestamp>.<body>` with the endpoint's
  signing secret (`CLERK_WEBHOOK_SIGNING_SECRET`), and a timestamp within 5 minutes of now, so a
  captured delivery cannot be replayed later. Nothing parses the body before the check.
- A missing, wrong or stale signature is a 400 `webhook_signature_invalid`; a signed delivery that
  Troupe cannot read is a 400 `webhook_payload_invalid`. Svix retries both and shows them as
  failed in Clerk's dashboard. Events Troupe does not use get a 204, so they are not retried.
- The body limit and the per-address rate limit apply as on every `/api` route.
- Without a signing secret every delivery is refused, and the API warns at start-up. Production
  requires the secret.
- Clerk includes the address and browser of the request behind each event. Troupe never logs or
  keeps them: log lines carry the provider, the delivery id, the event type and the outcome.

### Applying

- Each delivery is one unit of work: mark `(provider, delivery_id)` in `processed_webhooks`, then
  apply the change. A delivery seen before stops at the mark (the insert does nothing on a
  conflict), so Svix's retries and racing copies apply once. When applying fails, the mark rolls
  back too and the retry runs again.
- Svix does not promise order. Every change carries Clerk's `updated_at`, kept as
  `users.clerk_updated_at`, and the upsert writes only when the stored time is older or unknown:
  a `user.updated` overtaken by a newer one is ignored. The check sits in the statement itself
  (`on conflict ... do update ... where`), so two deliveries for one user cannot interleave.
- `user.created` and `user.updated` are handled alike: create the user if their first request has
  not already, otherwise update the email, its verification, the picture and, until the creator
  chooses their own (§14), the display name. The handle, bio, niches, links and time zone are
  Troupe's own, and webhooks never touch them.
- `user.deleted` anonymizes the user: email, handle, picture, bio and niches are cleared, links
  are deleted, the display name becomes `Deleted user`, `deleted_at` is set and the version moves
  on. The row stays, because
  memberships, tasks and payments point at it; sign-in is refused with `account_deleted`; and
  nothing brings it back, since later changes for a deleted user are ignored. A deletion for a
  user Troupe never saw stores an anonymized placeholder, so a late `user.created` cannot create
  them.
- Anonymizing a user records a `user.deleted` event addressed to that user (§10), for the features
  that keep per-user data to act on as they arrive: their memberships end (§16), their open
  applications are withdrawn with their files (§38), and their notifications, agent tokens,
  credits, security log and exports are deleted (§27, §28, §59, §60, §61).
- People delete their own account with `DELETE /api/v1/me` (§61): Troupe anonymizes them first, in
  the same way, then a job deletes them in Clerk, whose `user.deleted` then finds them deleted
  already.
- Marks are kept for 30 days, long after Svix stops retrying, then purged by
  `maintenance.purge-expired` (§9).

### Setting it up

In Clerk's dashboard, under Webhooks, add an endpoint at `<PUBLIC_API_URL>/api/webhooks/clerk`
for `user.created`, `user.updated` and `user.deleted`, and put its signing secret in
`CLERK_WEBHOOK_SIGNING_SECRET`. Clerk cannot reach `localhost`, so locally users come from their
first sign-in, as in §12, unless the API is reachable through a tunnel.

`src/infra/clerk-webhooks.test.ts` signs deliveries the way Svix does, with a secret made for each
run: good, forged, stale and tampered ones. `src/services/user-sync.test.ts` covers ordering,
repeats, deletions and placeholders; the users and processed-webhook contract tests run the same
cases on memory and Postgres; `src/http/routes/webhooks.test.ts` goes through HTTP; and
`src/container.pg.test.ts` races two copies of one delivery against Postgres.

## 14. Creator profiles (#12)

Creators invite each other by handle, and show the people they work with who they are: a name, a
bio, niches, links and a time zone, which due dates and briefs are shown in.

| Field         | Rule                                                                                                                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handle`      | 3 to 30 letters, digits, `_` and `.`, starting with a letter or digit, not ending with a dot, no two dots in a row. Stored in lowercase, a leading `@` dropped. Reserved words, and anything starting with `troupe`, are refused |
| `displayName` | 1 to 80 characters on one line                                                                                                                                                                                                   |
| `bio`         | Up to 500 characters, line breaks kept; `null` removes it                                                                                                                                                                        |
| `niches`      | Up to 10 tags of 2 to 30 letters, digits, spaces or `& ' + . / -`, in lowercase without repeats                                                                                                                                  |
| `timezone`    | An IANA name, stored as the runtime spells it (`america/new_york` becomes `America/New_York`). Offsets such as `+02:00` are refused                                                                                              |
| `socialLinks` | Up to 10 https links, in order, each on its platform's site (`website` may be any site), with no user name or password and no bare address                                                                                       |

- Text is NFC-normalized and stripped of control characters, zero-width spaces and bidirectional
  overrides, which could make one name read as another.
- Every broken rule is reported at once: a 422 `profile_invalid` (or `social_links_invalid`) with
  a field error per problem, each with its own code (`handle_reserved`, `timezone_unknown`,
  `url_not_https`, ...). Shape problems (unknown fields, wrong types, an empty change) stay 400s.
- Changes go through the user's version (§8): `PATCH /api/v1/me/profile` and
  `PUT /api/v1/me/social-links` need `If-Match`. `GET /api/v1/me` returns the account and the
  profile together, with the version.
- `profile updated` is logged with the names of the fields changed, never their values.

### Handles

- `users_handle_key` is a unique index on `lower(handle)`. The service checks first, so the usual
  case is a 409 `handle_taken` without a failed write. When two creators race for one handle, the
  index decides and the other gets the same 409; a container test races two requests on Postgres.
- A new handle releases the old one at once. Invitations (#15) resolve a handle to a user id when
  they are sent, so a released handle cannot redirect one.
- `GET /api/v1/handles/{handle}/availability` answers `available`, `yours`, `taken`, `reserved` or
  `invalid`, with a message, for checking as the creator types.

### Names from Clerk

Until a creator sets a display name in Troupe, it follows Clerk's (§13). Setting one sets
`display_name_chosen`; from then on Clerk's changes still update the email and picture, but leave
the name alone.

### What other people see (#89)

v1 is private (`docs/direction.md`): nobody can browse who is on Troupe. A profile is seen only by
its owner and by the people who share a current project with them, both being members and
neither having left. `canSeeProfile` in `src/domain/profiles.ts` is the rule, and
`MembershipRepository.shareProject` answers from current memberships, so leaving a project, on
either side, ends it at once. An owner also sees the profile of someone with an open application
to their project, until it closes (§38): `ApplicationRepository.reviewing` answers that.

- `GET /api/v1/creators/{handle}` returns a `CreatorProfile` (id, handle, name, picture, bio,
  niches, links and time zone) to those people only. Anyone else gets `creator_not_found`, the
  same 404 as a handle nobody holds, so a hidden profile never shows that it exists. The projects
  a creator shipped go with their profile: `GET /api/v1/creators/{handle}/credits` (§59).
- `GET /api/v1/creators?query=` finds only the searcher and the people who share a current project
  with them, as `CreatorSummary` items: id, handle, name, picture and niches. It matches 2 to 50
  characters anywhere in a handle or a name: the exact handle first, then handles that start with
  the query, then the rest, each in handle order (byte order, the same in memory and Postgres).
  The cursor holds the rank and handle of the last item. `pg_trgm` GIN indexes on the handle and
  the lowercased name keep `%query%` matching off a full scan; LIKE wildcards in a query match
  only themselves. In Postgres, an `exists` over two aliases of `project_members` keeps the
  results to co-members, answered by its (user, project) and (project, user) indexes.
- `GET /api/v1/handles/{handle}/lookup` finds who holds exactly one handle, as
  `{ handle, displayName }` and nothing else, so someone can invite a person they already know
  (#15). Nothing matches partly, and a deleted person's handle is a 404, like one nobody holds.
- Pictures come only with what the viewer may see: their own profile, co-members' profiles and
  search results, member lists (§16), the people on an invitation they sent or received (§17),
  and an applicant to a project they own while the application is open (§38). Nothing here ever
  holds the email or anything else about the account.
- Only creators with a handle who are not deleted can be found. Anonymizing (§13) clears the handle
  and deletes the links.
- Profiles, their credits, search, handle checks and handle lookups count against a per-user limit
  (`lookup`, 60 a minute), so nobody can walk every handle.
- Each of these takes the signed-in person as its viewer, so nothing acting for them, their own
  Claude Code included, sees more than they do.

`src/domain/profiles.test.ts` holds the rule tables. `src/services/profiles.test.ts` covers
versions, conflicts, availability, search and who sees which profile: their own, a co-member's,
a stranger's, after leaving, and a deleted person's. The users contract runs handles in any case,
links, search order, paging, wildcards and search among co-members on memory and Postgres, and the
projects contract runs `shareProject`. The route tests cover each status, the hidden profile's
404, a project ending for either side, the lookup and the 429.

## 15. Projects and permissions (#13)

A project is where a collab lives. Its creator is its first owner; others join through
invitations (#15) or applications (§38), first as someone joining, then as members once terms that
name them are agreed (§39).

| Status    | Meaning                                                   | Next                               |
| --------- | --------------------------------------------------------- | ---------------------------------- |
| `forming` | Created; the creators agree on terms (#16)                | `active` once terms are agreed     |
| `active`  | Running on an agreement (#17)                             | `done` when the owner completes it |
| `done`    | Finished and read-only: history and payouts stay readable | none                               |

| Field           | Rule                                                              |
| --------------- | ----------------------------------------------------------------- |
| `title`         | 1 to 120 characters on one line                                   |
| `description`   | The public pitch: Markdown, up to 5,000 characters (§35)          |
| `pitchVideoUrl` | An https link to the pitch video (§35)                            |
| `plan`          | The private plan, up to 10,000 characters, for members only (§35) |
| `timezone`      | An IANA name (§14); the creator's own when left out               |

- `project_members` holds one row per user and project (`project_members_project_user_key`), with
  the role (`owner`, `member` or `joining`, §39) and `role_id`, the role they were picked for
  (§36). Rows go when their project does (`on delete cascade`).
- Projects are listed newest first by id (UUIDv7), optionally by status; the cursor is the last
  id. Ids from paths and cursors are checked to be UUIDs before any query.
- Changes need `If-Match` (§8). `project.created` and `project.updated` (with the names of the
  fields changed) go to everyone in the project, someone joining included (§39).
- A project can be deleted only while forming and with nobody in it but its owner (409
  `project_not_forming`, 409 `project_has_members`). Anything further along is completed instead,
  so its history stays. `project.deleted` goes to the owner by user id, since the project, and so
  its member list, is gone.

### The policy

`domain/policies.ts` is the one place that says who may do what in a project. Each action has a
grant per role (`yes`, `no`, or `own`: only on items the actor created or is assigned to) and a
kind: `read`, `write`, `ledger` or `privacy`. A done project refuses `write`s (§19). Someone
joining (§39) reads the project and takes part in its terms; `workspace.read`, which covers all of
the work (the board, chat, files, notes, the feed, briefs, ops and invitations), waits until they
are a member.

| Action                            | Owner | Member | Joining | Kind    |
| --------------------------------- | ----- | ------ | ------- | ------- |
| `project.read`                    | yes   | yes    | yes     | read    |
| `workspace.read`                  | yes   | yes    | no      | read    |
| `project.update`                  | yes   | no     | no      | write   |
| `project.delete`                  | yes   | no     | no      | write   |
| `project.activate`                | yes   | no     | no      | write   |
| `project.complete`                | yes   | no     | no      | write   |
| `project.leave`                   | yes   | yes    | yes     | write   |
| `page.read`                       | yes   | no     | no      | read    |
| `page.open`                       | yes   | no     | no      | write   |
| `page.close`                      | yes   | no     | no      | privacy |
| `kit.manage`                      | yes   | no     | no      | write   |
| `kit.edit`                        | yes   | yes    | yes     | write   |
| `role.manage`                     | yes   | no     | no      | write   |
| `application.read`                | yes   | no     | no      | read    |
| `application.note`                | yes   | no     | no      | write   |
| `application.decide`              | yes   | no     | no      | write   |
| `member.manage`                   | yes   | no     | no      | write   |
| `member.show`                     | yes   | yes    | no      | write   |
| `member.hide`                     | yes   | yes    | yes     | privacy |
| `invite.create`                   | yes   | no     | no      | write   |
| `invite.suggest`                  | yes   | yes    | no      | write   |
| `terms.propose`                   | yes   | yes    | yes     | write   |
| `terms.respond`                   | yes   | yes    | yes     | write   |
| `terms.withdraw`                  | yes   | own    | own     | write   |
| `task.create`                     | yes   | yes    | no      | write   |
| `task.update`                     | yes   | own    | no      | write   |
| `task.delete`                     | yes   | own    | no      | write   |
| `task.waive_review`               | yes   | no     | no      | write   |
| `submission.create`               | own   | own    | no      | write   |
| `submission.withdraw`             | yes   | own    | no      | write   |
| `submission.review`               | yes   | no     | no      | write   |
| `submission.request_agent_review` | yes   | own    | no      | write   |
| `submission.agent_review`         | yes   | yes    | no      | write   |
| `submission.escalate`             | own   | own    | no      | write   |
| `review_policy.update`            | yes   | no     | no      | write   |
| `task.propose`                    | yes   | yes    | no      | write   |
| `note.add`                        | yes   | yes    | no      | write   |
| `message.post`                    | yes   | yes    | no      | write   |
| `message.edit`                    | own   | own    | no      | write   |
| `message.delete`                  | yes   | own    | no      | write   |
| `chat.mark_read`                  | yes   | yes    | no      | read    |
| `asset.add`                       | yes   | yes    | no      | write   |
| `asset.delete`                    | yes   | own    | no      | write   |
| `brief.create`                    | yes   | no     | no      | write   |

`decide` checks, in order:

1. **The channel.** A creator's own Claude Code (`via: claude_code`, #26) may only take the actions
   on the agent allowlist: `project.read`, `workspace.read`, `task.update`, `task.propose`,
   `note.add`, `message.post`, `asset.add` (§30, §31), `application.read`, `application.note` (§41),
   `kit.edit` (§42), `submission.create` (§43), `submission.agent_review` (§45), `cost.read`,
   `cost.propose` and `cost.remind` (§52), `money.read` (§56), `offer.read` (§57) and
   `settle_up.read` (§58), and then only as the role allows, so a member's agent moves only the
   tasks its person made or is assigned, hands in only the work of tasks assigned to them, reviews
   only teammates' work, proposes costs only for the tasks its person made, and only an owner's
   reads applications. Accepting terms, approving work or asking for changes (§44), withdrawing or
   escalating it, asking for Claude Code reviews of it (§45), deciding on applications or costs,
   managing members, the kit's template, the review policy and moving money need the creator in the
   web app: 403 `agent_not_allowed`.
2. **The role.** 403 `not_allowed`, with the action in `details`.
3. **A done project.** It allows only `read`, `ledger` and `privacy` actions: 409 `project_done`.

Services call it through `Authz`. `access` loads the membership first: someone outside the project
gets 404 `project_not_found`, the same as for a project that does not exist, and never waits on or
takes the project's row lock. With `forUpdate` it then locks the project and reads the membership
again under the lock. `require` adds the policy check. Actions outside any project, such as
creating one, refuse agents with `assertWebActor`.

`GET /api/v1/projects/{projectId}/permissions` returns the caller's role, the actions it allows
now and those it allows on their own items, so the web app shows only controls that will work.
The server checks every request regardless.

### Tests

- `src/domain/policies.test.ts` writes the policy out by hand for every action × role × status ×
  channel, so changing a grant means changing the table. An `own` grant is tested through
  `terms.withdraw` (§18) and a variant policy.
- The route permission matrix (`src/http/route-permissions.test.ts`) lists every operation with
  who may call it: `public`, `signed-in`, `joining`, `member` or `owner`. A project route must
  answer 404 to a stranger, 403 to anyone its role refuses (a member on an owners-only route,
  someone joining on the work), and let its role through, and a route that refuses anyone by role
  documents its 403. Only routes under `/api/v1/projects/{projectId}` may need a role, and every one
  of them must. In a done project
  reads go on and writes get 409 `project_done`, apart from marking chat read (§24), which only
  records the caller's own reading, and closing the project page or rotating its link (§35),
  which only take it out of reach.
- The project contract runs memory and Postgres: paging, the status filter, the cascade and the
  one-membership rule.

## 16. Memberships and referral codes (#14)

Owners run a project; members work in it and share in it; someone joining has been picked and
works in it once terms that name them are agreed (§39). A project always keeps an owner, and
everyone in it carries a referral code, so what they bring in is credited to them.

- **Rows are kept.** Ending a membership (leaving, being removed, a deleted account) sets
  `left_at`; tasks, sales and payouts keep pointing at the member. Only current memberships are
  found, counted or listed, so someone who left gets 404 for the project like any stranger. A
  user has one row per project (`project_members_project_user_key`); joining again reuses it,
  keeping the referral code (§17).
- **Referral codes** are 8 characters from `23456789ABCDEFGHJKMNPQRSTVWXYZ` (no 0, 1, I, L, O or
  U), drawn with `crypto.randomInt` and unique (`project_members_ref_code_key`). 30^8 codes make
  guessing one impractical and a collision on insert so unlikely that it is left to fail.
  Codes are read in any case, with spaces or dashes ignored. Public links carry the code as
  `?ref=`; `GET .../members/me/referral` returns the caller's.
- **The last-owner rule.** Demoting, removing or leaving as the last owner is a 409
  `last_owner`. Every change takes the project's row lock first (`Authz` with `forUpdate`), and
  only then counts owners, so two owners stepping down at once cannot both pass. A container test
  on Postgres holds both membership rows until both requests wait, then checks that exactly one
  owner remains; it fails without the lock.
- **Handing over.** `transfer-ownership` makes another member an owner and the caller a member
  in one unit. Someone joining can't be handed the project, nor made an owner or a member by a
  role change: 409 `member_joining` (§39).
- **Deleted accounts.** The `memberships` consumer of `user.deleted` (§13) ends the user's
  memberships, locking their projects in id order. A project left with no owner passes to whoever
  joined earliest of those who work in it, or else of those still joining, since a project always
  keeps an owner; one left with nobody stays, unseen.

| Endpoint                                          | Who      | Result                                                                                    |
| ------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| `GET /api/v1/projects/{id}/members`               | everyone | Current members, earliest joined first, with their role, `roleId` and `payoutReady` (§48) |
| `PATCH /api/v1/projects/{id}/members/{memberId}`  | owners   | Change the role                                                                           |
| `DELETE /api/v1/projects/{id}/members/{memberId}` | owners   | End the membership (`removed`)                                                            |
| `POST /api/v1/projects/{id}/leave`                | everyone | End your own (`left`)                                                                     |
| `POST /api/v1/projects/{id}/transfer-ownership`   | owners   | Hand the project to a member                                                              |
| `GET /api/v1/projects/{id}/members/me`            | everyone | Your own membership (§39)                                                                 |
| `GET /api/v1/projects/{id}/members/me/referral`   | everyone | Your referral code                                                                        |
| `PATCH /api/v1/projects/{id}/members/me`          | everyone | Whether the project page shows you (§37)                                                  |

In these tables, `everyone` is everyone in the project, someone joining included, and `members`
the owners and members who work in it (§39).

Events: `member.role_changed` goes to everyone; `member.left` (with the reason: `left`,
`removed` or `account_deleted`) goes by user id to whoever remains and to the member who left,
who is no longer a member. Ending a membership withdraws the work the member had under review
(§43), and unassigns their tasks (§21) and checklist items (§22), in the same unit. Later
features react to `member.left` to clean up after the member, such as deactivating links.

## 17. Invitations (#15)

Creators join a project only by invitation, and only by saying yes. Owners invite; members
suggest, and an owner's approval sends the suggestion. An invitation names an existing creator by
handle, or anyone by email address.

```mermaid
stateDiagram-v2
  [*] --> suggested: a member invites
  [*] --> pending: an owner invites
  suggested --> pending: an owner approves (sent)
  pending --> accepted: the invitee accepts (joins)
  pending --> declined: the invitee declines
  suggested --> revoked: an owner withdraws it
  pending --> revoked: an owner withdraws it
  suggested --> expired: 14 days pass
  pending --> expired: 14 days pass
  expired --> pending: an owner resends it
```

- **Open** means `suggested` or `pending`. A person has at most one open invitation per project,
  by user and by address (partial unique indexes; a second is a 409 `invitation_exists`). A
  project has at most 20 open invitations (`too_many_invitations`) and 20 members
  (`project_full`). Closed invitations stay as a record and block nothing.
- **Expiry.** Each is open for 14 days from when it was sent (or suggested). Past that it is gone
  at once, whether or not the `invitations.expire` sweep has marked it: answering, claiming or
  previewing it is a **410** `invitation_expired`. Answering one that is closed in any other way
  is a 409 naming its status, such as `invitation_revoked`. An owner can resend a pending or
  expired invitation: a new expiry, a new link, and the old link stops working.
- **Locks.** Every change takes the project's row lock first, then reads the invitation again.
  Accepting counts members under that lock, so two invitees cannot both take a project's last
  place; a container test on Postgres holds the project row until both acceptances wait, and fails
  without the lock.
- **Joining** adds the membership in the same unit as the acceptance, as someone joining, who
  becomes a member once terms that name them are agreed (§39). Someone who left comes back on
  their old row with the same referral code (§16). A done project takes nobody
  (`project_done`). Agents never answer invitations: accepting, declining and claiming are web
  only.

### Email links

An invitation by email carries a link to the web app with a secret token:
`<web origin>/invitations/claim#token=…`, for the first `WEB_ORIGIN`. An invitee with an account
(by handle, or once they claimed it) hears through their notifications (§27), in the app and, as
they chose, by the same email, linking to `/invitations`, where they see it signed in.

```mermaid
sequenceDiagram
  participant O as Owner
  participant A as API
  participant I as Invitee's browser
  O->>A: POST /projects/{id}/invitations { email }
  A-->>I: email: /invitations/claim#token=T (only SHA-256(T) is stored)
  I->>A: POST /public/invitations/preview { token: T }
  A-->>I: project title, inviter, g…@example.com, expiry
  Note over I: signs up or in with Clerk
  I->>A: POST /invitations/claim { token: T }
  A-->>I: the invitation, now addressed to the user
  I->>A: POST /invitations/{id}/accept
  A-->>I: accepted, and the user is a member
```

- The token is 32 random bytes (base64url); only its SHA-256 is stored, so a database leak gives
  no usable link (ADR 0011). It sits in the URL fragment, which browsers never send to a server or
  in a `Referer`, and the web app posts it in a request body, never a URL: tokens stay out of
  access logs.
- **Preview** is public and shows no ids and only a hint of the address.
- **Claim** needs the signed-in user's verified address to be the invited one (403
  `email_unverified` or `email_mismatch`). It attaches the invitation to the user; they then
  accept or decline it like an invitation by handle. Claiming twice changes nothing; another
  account claiming it after that is a 409 `invitation_claimed`.

| Endpoint                                               | Who       | Result                                   |
| ------------------------------------------------------ | --------- | ---------------------------------------- |
| `POST /api/v1/projects/{id}/invitations`               | members   | Owners send; members suggest (201)       |
| `GET /api/v1/projects/{id}/invitations`                | members   | Newest first, by `status`, paginated     |
| `POST /api/v1/projects/{id}/invitations/{iid}/approve` | owners    | Send a suggestion                        |
| `POST /api/v1/projects/{id}/invitations/{iid}/revoke`  | owners    | Withdraw an open invitation              |
| `POST /api/v1/projects/{id}/invitations/{iid}/resend`  | owners    | New link and expiry (pending or expired) |
| `GET /api/v1/me/invitations`                           | signed in | Pending invitations addressed to you     |
| `POST /api/v1/invitations/{iid}/accept`, `.../decline` | invitee   | Answer it                                |
| `POST /api/v1/public/invitations/preview`              | anyone    | What a link is for                       |
| `POST /api/v1/invitations/claim`                       | signed in | Attach an email invitation to you        |

The issue named `GET` routes with the token in the path; they became `POST` bodies to keep tokens
out of logs.

While email is off (`EMAIL_MODE=disabled`, §11), sending an invitation by email (creating it,
approving a suggestion, resending) answers with the invitation's `link`, for the owner to pass on
themselves; otherwise `link` is null. A response with a link is `Cache-Control: no-store`, so the
idempotency store never keeps it, and a retry with the same `Idempotency-Key` is refused rather
than shown the link again (§8). Only the invited, verified address can claim it, as by email.
Resending makes a new link, and the old one stops working.

Events go to the owners: `invitation.suggested`, `.sent` (also on approval and resend),
`.revoked`, `.declined` and `.expired`. `invitation.accepted` goes to all members, and
`member.joining` to everyone (§39). Joining cancels the project's open terms proposal in the same unit, since it no longer
covers everyone (§18); a creator who joins an active project has no share until an amendment
names them (§19).

## 18. Terms proposals (#16)

Before work starts, the members agree on terms: dates, deliverables (who delivers what, how many,
by when), notes, and how the money works: what each member is paid and where the money comes from
(§40). They negotiate in numbered versions, one open at a time, until every member has accepted
the same one.

```mermaid
stateDiagram-v2
  [*] --> open: a member proposes (and accepts it)
  open --> accepted: the last member in the split accepts
  open --> superseded: a member counters it with the next version
  open --> declined: a member declines it
  open --> withdrawn: its proposer, or an owner, withdraws it
  open --> cancelled: a member joins or leaves
```

- **Versions.** Each proposal is the project's next version (1, 2, 3…), numbered under the
  project's row lock. At most one is open (a partial unique index). Proposing while one is open
  is a 409 `proposal_open` (with `openVersion` in `details`) unless the proposal names it in
  `basedOnVersion`: it is then a counter-offer, and the open version is `superseded` in the same
  unit. Once a version closes, the next starts afresh or builds on any earlier version.
- **Deliverables keep their keys.** Sending back a deliverable's `key` keeps it across versions,
  so a diff can say it changed rather than that one went and another came. A key that is not in
  the version built on is a 422 `deliverable_unknown`.
- **The split** names every member exactly once, with their pay: a share, a fixed amount or credit
  only (§40). The shares add up to 10,000 bps (§4), and at least one member has one; a share may
  be 0. Problems are a 422 `terms_invalid` with field errors:

  - `split`: `share_missing`, `split_total` or `member_missing`; on a line, `not_a_member`,
    `member_repeated`, `bps_invalid` or `amount_invalid`.
  - `deliverables`: `too_many_deliverables` (over 50); on an item, `deliverable_unknown`,
    `deliverable_repeated`, `not_a_member`, `description_empty`, `description_too_long` (over
    500), `quantity_invalid` (a whole number from 1 to 1,000) or `date_invalid`.
  - Dates and notes: `date_invalid` (dates are `YYYY-MM-DD`), `end_before_start`,
    `release_before_start`, `notes_too_long` (over 5,000 characters).
  - The money terms' own: on `currency`, `sources` and `conceptOwnerId` (§40).

- **Agreeing.** The proposer accepts on proposing; each member accepts once, and accepting again
  changes nothing. When the last member in the split accepts, the version is `accepted` and
  `terms.accepted` is recorded, once. Every answer takes the project's row lock first, so two
  members accepting at the same moment are counted one after the other. A container test on
  Postgres holds the project row until both acceptances wait, and fails without the lock: each
  answer then sees only its own acceptance, and nobody agrees. A project of one agrees as soon as
  its member proposes.
- **Only the open version** can be answered. Accepting, declining or withdrawing any other is a
  409 naming its status, such as `proposal_superseded`. A proposer withdraws rather than declines
  (409 `own_proposal`). Withdrawing is for the proposer or an owner: `terms.withdraw` is the
  policy's first `own` grant (§15).
- **When the members change**, the open version no longer covers everyone. Joining (§17), leaving,
  being removed and a deleted account (§16) cancel it in the same unit of work as the membership
  change, with `terms.cancelled` naming the reason (`member_joined` or `member_left`), so the two
  never disagree. Completing the project cancels it too (`project_completed`, §19). A version whose members changed some other way cannot be accepted: 409
  `proposal_outdated`.
- **Agents** never propose or answer: the policy keeps terms to the web app (403
  `agent_not_allowed`). A done project takes no changes (409 `project_done`).

| Endpoint                                                | Who               | Result                                       |
| ------------------------------------------------------- | ----------------- | -------------------------------------------- |
| `GET /api/v1/projects/{id}/terms/draft`                 | everyone          | What a new proposal starts from (§40)        |
| `GET /api/v1/projects/{id}/terms/proposals`             | everyone          | Newest version first, paginated              |
| `POST /api/v1/projects/{id}/terms/proposals`            | everyone          | Propose, or counter with `basedOnVersion`    |
| `GET /api/v1/projects/{id}/terms/proposals/{v}`         | everyone          | One version, with whom it is `awaiting`      |
| `POST /api/v1/projects/{id}/terms/proposals/{v}/accept` | everyone          | Accept the open version                      |
| `POST .../{v}/decline`                                  | everyone          | Decline it (not its proposer)                |
| `POST .../{v}/withdraw`                                 | proposer or owner | Withdraw it                                  |
| `GET .../{v}/diff?against=`                             | everyone          | What changed since `against` (or its parent) |

**Diff.** `startDate`, `endDate`, `releaseDate`, `notes`, `currency`, `costsRepaidFirst`,
`conceptOwnerId` and `leaverRule` are `{ from, to }`, or `null` when unchanged. `deliverables`
lists the added and changed ones in the new version's order, each change naming its `fields`,
then the removed ones, and `sources` does the same. `split` lists the members whose pay changed,
in the new version's order, then any who left it; `from` and `to` are each a pay (`kind` and its
amount), or `null` for a member the version did not list. A version that answers no other needs
`against`: 422 `diff_base_missing`.

**Events**, all to everyone in the project (§39): `terms.proposed` (`proposalId`, `version`, `parentVersion`,
`supersededVersion`), `terms.member_accepted` and `terms.declined` / `terms.withdrawn`
(`proposalId`, `version`, `userId`), `terms.accepted` (`proposalId`, `version`) and
`terms.cancelled` (`proposalId`, `version`, `reason`). The unit that records `terms.accepted` also
freezes the terms into the project's next agreement (§19).

**Storage.** `terms_proposals` holds a row per version (unique per project and version; a partial
unique index allows one open), with `terms_deliverables` (in order), `terms_split_lines`,
`terms_sources` (in order) and `terms_acceptances` as children. A version is written whole in one unit of work, and goes with
its project.

## 19. Project lifecycle and agreements (#17)

Accepted terms become a frozen agreement, and work and money follow it. A project moves forming →
active → done, never back; owners take each step.

```mermaid
stateDiagram-v2
  [*] --> forming: a creator creates it
  forming --> [*]: its owner deletes it, alone in it
  forming --> active: an owner activates it (an agreement, two members)
  active --> done: an owner completes it
  note right of active: accepted amendments become the next agreement version
  note right of done: read-only, apart from money and privacy requests
```

- **Agreements.** When the last member accepts a proposal, the same unit of work freezes it into
  the project's next agreement: version 1, then one more per accepted amendment. It is a copy of
  the dates, notes, deliverables, money terms (§40) and who accepted, in force from that moment
  (and never before the previous version). Nothing changes it: the repository has no update, and
  in Postgres a trigger refuses every `UPDATE` on the five agreement tables. It goes only with its project. An
  outbox consumer of `terms.accepted` would leave a moment where accepted terms have no agreement
  (ADR 0012).
- **In force.** `agreements/at?time=` returns the latest version that had taken effect by then.
  Revenue (#39) splits each sale by the agreement in force when it happened, so an amendment never
  reaches back. Members who joined after an agreement have no pay in it until an amendment names
  them; members who left keep theirs until an amendment drops them, since an amendment covers
  exactly the current members (§18).
- **Activating** needs an agreement (409 `agreement_missing`) and at least two owners or members,
  not counting anyone still joining (409 `too_few_members`). It runs under the project's row lock, so a member leaving at the same
  moment is counted before or after it, not both. An active project answers 409 `project_active`.
- **Completing** is for an active project (409 `project_forming` otherwise). It cancels an open
  proposal, which can no longer be agreed (`terms.cancelled`, reason `project_completed`), and
  in the same unit gives everyone who made the project a credit on their profile (§59).
- **Done is read-only.** A done project refuses the policy's `write` actions with 409
  `project_done` (§15). It still allows reads, and `ledger` and `privacy` actions: sales, refunds
  and payouts arrive after the work is over (#39–#41), and so do data requests (§61). Webhook
  deliveries are nobody's action in a project, so the policy never stops them. The route
  permission matrix completes a project and checks every project route: reads still work, every
  write is a 409 `project_done`.
- **Times.** `activatedAt` and `completedAt` record each step; a check constraint
  (`projects_lifecycle_check`) gives each status exactly the timestamps of the steps that led to
  it.

| Endpoint                                        | Who      | Result                              |
| ----------------------------------------------- | -------- | ----------------------------------- |
| `POST /api/v1/projects/{id}/activate`           | owners   | Forming → active                    |
| `POST /api/v1/projects/{id}/complete`           | owners   | Active → done                       |
| `GET /api/v1/projects/{id}/agreements`          | everyone | Newest version first, paginated     |
| `GET /api/v1/projects/{id}/agreements/current`  | everyone | The latest version (404 before any) |
| `GET /api/v1/projects/{id}/agreements/{v}`      | everyone | One version                         |
| `GET /api/v1/projects/{id}/agreements/at?time=` | everyone | The version in force at `time`      |

Members' own Claude Code may read agreements too (`project.read`), to know what was agreed.

Events, all to everyone in the project: `agreement.created` (`agreementId`, `version`,
`proposalVersion`, `effectiveFrom`), `project.activated` (`agreementVersion`) and
`project.completed`. The unit that records an agreement also makes everyone joining a member, each
with `member.joined` (§39).

## 20. Activity feed (#18)

Every project has a feed of what happened in it, built from its domain events (§10).

- **One entry per event.** The `activity` consumer takes every event that has a project and adds
  an entry with the event's id, type, actor, `via`, object, payload (`data`) and audience. The
  entry's id is the event's, so a redelivered event adds nothing, even after its processed record
  is purged. An event outside any project (`user.deleted`), or of a project deleted since, has no
  feed and is skipped. So are unlisted types (`UNLISTED_TYPES`): `task.reordered` (a task put
  elsewhere in its own column), `checklist.item_moved` (an item elsewhere in its checklist) and
  `role.reordered` (a role elsewhere in the project's list, §36) still reach the outbox for
  anything that keeps a board live, but are not worth reading about later. Chat messages
  (`message.*`, §23) are read in their channel, so the feed does not repeat them. Reminders, of
  release day (`release.reminded`, §42) and to set up a payout account (`payout_account.needed`,
  §48), are for their people's notifications. Entries go with their project.
- **What it is about.** `object` is what the app links to: the project for `project.*` events;
  otherwise the object of the event's subject whose id the payload holds. That is `membership`
  for `member.*` (`membershipId`), `proposal` for `terms.*` (`proposalId`), `invitation`,
  `agreement` and `task` (`taskId`, §21), and the task for `checklist.*` (§22). It is null when
  the payload holds none.
- **Who sees it.** An entry keeps its event's audience, and every read filters by it in SQL, as
  `canSee` decides, by the reader's role at that moment. Owners and members see `everyone`
  entries (the project, its roles, members and terms) and `members` entries (the work). Owners
  also see `owners` entries (invitations, until one is accepted, and applications). Someone
  joining reads no feed (`workspace.read`, §39), but hears `everyone` events live (§25). A `users` entry (a private lane,
  a member leaving) shows only to the people it names. ADR 0013 explains why the audience is
  copied rather than fanned out per reader.
- **How it was done.** `via` says `web`, `claude_code` (a member's own Claude Code, #27) or
  `system` (Troupe acting for someone), taken from the event.
- **Order and pages.** Newest first by time, ties by id, on an index of
  `(project_id, created_at, id)` read backwards (§23's Paging). The cursor is the last entry's
  time and id. Entries appear a moment after the change, once the relay has delivered its event.
- **Filters.** `type` takes a whole type (`terms.proposed`) or a subject (`terms`) for all of its
  types. It matches with `starts_with`, so an underscore is never a wildcard. `actorId` narrows
  to one person.

| Endpoint                                                           | Who     | Result                                |
| ------------------------------------------------------------------ | ------- | ------------------------------------- |
| `GET /api/v1/projects/{id}/activity?type=&actorId=&limit=&cursor=` | members | The entries you may see, newest first |

Each entry names its actor as a `Person`; a deleted account reads "Deleted user". Members' own
Claude Code may read the feed too (`project.read`).

The repository contract runs the same cases on memory and Postgres. They include every audience
checked against `canSee`, ties in time, and the type filter's edge cases. In Postgres, checks
refuse an unknown `via`, half an object, and an audience whose kind and ids disagree, and in a
long feed, a page (the first, or one further on) reads the index backwards with no sort. A
consumer job delivered twice adds one entry. The API and worker containers build a feed from real
requests, in order, with the owners' invitation hidden from the member.

## 21. Board and My lane (#19)

Each project's work lives on a board: tasks in columns by status, each column in order. Each
member also has a lane: everything in the project that is theirs to do.

- **Tasks.** A number in its project (`T-12`, §30), a title (one line, up to 200 characters), a
  Markdown description (up to 20,000), a
  kind (`work` makes what was agreed; `ops` is an errand such as booking a venue, §22), an
  assignee (a current member, or nobody), a due date (`YYYY-MM-DD` in the project's time zone), a
  status, a priority (`low`, `normal`, `high`, `urgent`), up to 10 labels (lowercased, each once,
  up to 30 characters), the agreed deliverable it works towards (by its key, §19), and whether it
  needs review. Every rule broken is reported at once: 422 `task_invalid`, with a field error and
  code per problem.
- **Columns.** `todo`, `in_progress`, `blocked`, `in_review`, `done`. People move tasks between
  them, except where review decides:

  | Move                                   | Rule                                                                                                              |
  | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
  | Into `blocked`                         | Needs a reason (422 `blocked_reason_required`), kept while it stays blocked, dropped when it leaves               |
  | Into `in_review`                       | Only by handing in its work (§43): 409 `submission_required`                                                      |
  | Out of `in_review`                     | Only by its review (#34), or its work withdrawn (§43): 409 `task_in_review`; reordering within the column is fine |
  | Into `done`, for a task needing review | Only through review: 409 `review_required`                                                                        |

  A new task starts in `todo` unless it says otherwise, and only where a move from `todo` could
  take it. A task keeps when it last moved into `done` (`doneAt`, #31), set exactly while it is
  done: leaving the column clears it, and a move within it keeps it. The daily brief counts work
  done from it (§33), as a later edit to finished work moves `updatedAt` too.

- **Order.** A column is ordered by each task's rank: a base-36 fraction written as a string
  (`0-9a-z`, never ending in `0`) and compared byte by byte, as `text collate "C"` in Postgres and
  plain `<` in memory. A move names the task to go after in the target column (or none, for
  first) and writes one rank between the new neighbours; `rankBetween` always finds room, so no
  other task is rewritten. A new task goes last in its column. At either end of a column a rank is
  one step past its neighbour (`i` then `j`), so a column that grows at one end gains a character
  only every 35 tasks or so (a thousand tasks: 30 characters); moves into one gap add about a
  character every five. Every change runs under the project's row lock, so two moves at the same
  moment never share a rank. ADR 0014 explains the choice. A move that leaves a task where it is
  changes nothing.
- **Who may change what.** Any member adds tasks. Members change and move the tasks they created
  or are assigned to, and delete the ones they created; owners any task, except one with work
  under review or approved (409 `task_has_submission`, §43). Only owners turn off
  `requiresReview` (`task.waive_review`), because the review guards what was agreed. A change
  names the version it was made against (`If-Match`, §8); a move does not, since it only places
  the task. Members' own Claude Code reads the board (`project.read`); its task tools come with
  #28.
- **Assignees.** Only a current member (422 `not_a_member`). When a membership ends (left,
  removed, or the account deleted), the same unit unassigns the member's tasks, each as a new
  version with its own `task.updated`.
- **Deliverables.** `deliverableKey` must name a deliverable of the current agreement (422
  `deliverable_unknown`). An amendment that drops the deliverable leaves the key on the task; the
  lane shows only current deliverables.
- **My tasks.** The caller's tasks across the projects they are a current member of, leaving out
  done projects, soonest due first and undated last (ordered by
  `coalesce(due_date, '9999-12-31')`, then id). Open statuses unless one is asked for.
- **My lane.** The caller's open tasks in one project, soonest due first (up to 100, with
  `moreTasks` when there are more), and the deliverables they agreed to under the current
  agreement, each with every task linked to it in board order. The work they handed in is listed
  by submitter (§43).

| Endpoint                                                                                     | Who             | Result                                  |
| -------------------------------------------------------------------------------------------- | --------------- | --------------------------------------- |
| `POST /api/v1/projects/{id}/tasks`                                                           | members         | A new task, last in its column          |
| `GET /api/v1/projects/{id}/tasks?status=&assigneeId=&kind=&label=&dueBefore=&limit=&cursor=` | members         | The board in rank order, then id        |
| `GET /api/v1/projects/{id}/tasks/{taskId}`                                                   | members         | One task, with its version as the ETag  |
| `PATCH /api/v1/projects/{id}/tasks/{taskId}` (If-Match)                                      | own, owners     | The changed task                        |
| `POST /api/v1/projects/{id}/tasks/{taskId}/move`                                             | own, owners     | The task in its new place               |
| `DELETE /api/v1/projects/{id}/tasks/{taskId}`                                                | creator, owners | Deleted                                 |
| `GET /api/v1/me/tasks?projectId=&status=&limit=&cursor=`                                     | signed in       | Your tasks, soonest due first           |
| `GET /api/v1/projects/{id}/lanes/me`                                                         | members         | Your open tasks and agreed deliverables |

`assigneeId=none` lists unassigned tasks; `dueBefore` leaves out undated ones. The board's cursor
is the last task's rank and id; my tasks' is its due date (or `9999-12-31`) and id.

| Event            | Payload                                                      |
| ---------------- | ------------------------------------------------------------ |
| `task.created`   | `taskId`, `title`, `status`, `assigneeId`                    |
| `task.updated`   | `taskId`, `title`, `fields` (in a fixed order), `assigneeId` |
| `task.moved`     | `taskId`, `title`, `from`, `to`                              |
| `task.reordered` | `taskId`, `status` (not in the activity feed)                |
| `task.deleted`   | `taskId`, `title`                                            |

All go to the project's members.

Tests cover the move rules and every field error as tables, and ranks with 3,000 random moves in
a model column, 500 moves into one gap, and growth at either end. The policy tables include the
task actions. The repository contract runs on memory and Postgres: filters, pages, a column's
neighbours, my tasks across current projects only, linked tasks and unassigning; Postgres also
checks the rank column's collation and refuses rows that break the table's checks. A service test
makes 300 random moves through the board and compares every column with a model. Through the
containers, a leaver's task is unassigned with memory data, and in Postgres tasks added or moved
at the same moment get distinct ranks, in order.

## 22. Ops tasks (#20)

An ops task is an errand rather than work on a deliverable: booking a venue, renting gear,
arranging travel. It sits on the board like any task (§21), and adds details and a checklist.

- **Details.** A category (`venue`, `vendor`, `travel`, `equipment`, `permits`, `other`), the
  vendor's contact (name, email, phone, link) and a budget note. Any part may be null, and a blank
  detail counts as none. The name and phone are one line each (up to 120 and 40 characters). The
  phone holds digits with the usual separators, and maybe an extension, with at least five digits.
  The email is lowercased. The link must be https to a named site, by the check profile links use
  (`urls.ts`), since the app renders it as a link; Postgres refuses any other link too. Every rule
  broken is reported at once: 422 `ops_invalid`.
- **No money.** The budget note is words (up to 500 characters), never an amount Troupe acts on.
  Paying a vendor goes through shared costs (#42–#45).
- **Part of the task.** Setting the details changes the task: it needs the task's version
  (`If-Match`) and makes a new one, so edits to a task and to its details never overwrite each
  other unseen. Details as they already are change nothing. `GET .../ops` returns the details and
  the checklist together, with the task's version as `taskVersion` and the ETag.
- **Checklist.** Up to 100 items (409 `checklist_full`), each one line of up to 200 characters,
  with an assignee (a current member, 422 `not_a_member`). Checking an item off records who and
  when (`doneBy`, `doneAt`, set exactly while it is done). Items are ordered by rank like a board
  column (§21, ADR 0014): a new item goes last, and a move names the item to go after. Items have
  versions of their own: a change needs the item's version and a move does not; neither changes
  the task's version.
- **Only ops tasks.** Details and checklists on a `work` task are 409 `task_not_ops`, reading
  them included. A task whose kind changes to `work` keeps them out of sight; they come back if
  it becomes an ops task again.
- **Who may do what.** Members read the details and checklist, and nobody else does, so a
  vendor's contact never leaves the project. Whoever may change the task (its creator, its
  assignee, owners: `task.update`) sets the details and adds, changes, moves and deletes items.
  Whoever an item is assigned to may also check it off and back, and change nothing else about it.
  Members' own Claude Code reads them (`project.read`); writes come with its task tools (#28).
- **Leaving.** The unit that ends a membership unassigns the member's checklist items with their
  tasks, each as a new version with its own `checklist.item_changed`.
- **Cascades.** Details and checklist items reference their task by project and task together
  (`ops_details_task_fk` and `checklist_items_task_fk`, to `tasks_scope_key`), as messages
  reference their channel (§23). Each stays in its task's project, and goes with the task, and so
  with the project, through an index: the details' primary key and `checklist_items_task_idx`.

| Endpoint                                                                   | Who                                     | Result                                     |
| -------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------ |
| `GET /api/v1/projects/{id}/tasks/{taskId}/ops`                             | members                                 | Details and checklist, the task's version  |
| `PUT /api/v1/projects/{id}/tasks/{taskId}/ops` (If-Match)                  | own, owners                             | The details as set, the task's new version |
| `POST /api/v1/projects/{id}/tasks/{taskId}/checklist`                      | own, owners                             | A new item, last                           |
| `PATCH /api/v1/projects/{id}/tasks/{taskId}/checklist/{itemId}` (If-Match) | own, owners; the item's assignee (done) | The changed item                           |
| `POST /api/v1/projects/{id}/tasks/{taskId}/checklist/{itemId}/move`        | own, owners                             | The item in its new place                  |
| `DELETE /api/v1/projects/{id}/tasks/{taskId}/checklist/{itemId}`           | own, owners                             | Deleted                                    |

| Event                                                                          | Payload                                                                      |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `task.ops_changed`                                                             | `taskId`, `title`, `category`, `fields` (`category`, `vendor`, `budgetNote`) |
| `checklist.item_added`, `checklist.item_deleted`                               | `taskId`, `title` (the task's), `itemId`, `text`, `assigneeId`, `done`       |
| `checklist.item_changed`, `checklist.item_checked`, `checklist.item_unchecked` | The same, with `fields` (`text`, `done`, `assigneeId`)                       |
| `checklist.item_moved`                                                         | `taskId`, `itemId` (not in the activity feed)                                |

All go to the project's members. None carries the vendor's contact or the budget note: events
also feed realtime (#23) and notifications (#25), which reach further than the project's pages.

Tests cover every field rule as a table, change detection and the done stamps. The repository
contract runs on memory and Postgres: replacing details, partial vendors, checklist order with
ties, changes scoped to their task, unassigning a leaver's items, and the cascades with the task
and the project. Postgres also checks the rank collation and refuses rows that break the checks
(an unknown category, a link that is not https, half a done stamp) or sit in another project than
their task. Service tests compare 200 random moves with a model list and cover each permission,
the item assignee's included. Through the containers, an ops task runs on memory data with item
moves left out of the feed, and in Postgres items added or moved at the same moment get distinct
ranks, in order.

## 23. Chat (#21)

Each project has a group chat, a thread for each task, and a private lane for each member.

- **Channels.** `project` is the project's group chat. `task` is a task's thread, and goes with
  its task. `lane` is one member's own channel, where they and their own Claude Code work on
  their part; with their tasks (§21's My lane) it makes up the member's lane. There is one of each:
  partial unique indexes on the project (`project`) and the project and member (`lane`), and a
  unique index on the task, which only threads have.
- **Opened when first needed.** Channels are not made with the project, the membership or the
  task. `GET .../channels` ensures the project's channel and the caller's lane, and `?taskId=`
  ensures that task's thread. Ensuring inserts with `on conflict do nothing`, then reads the row,
  so members opening chat at the same moment get the same channel. Nothing needs a backfill, and
  a member who rejoins finds their lane as they left it.
- **Who sees what.** Members see the project's channel and every task thread. A lane is its
  member's alone: anyone else, owners included, gets 404 `channel_not_found`, as for a channel
  that does not exist. The list shows the project's channel, your lane, then up to 100 task
  threads that have messages, the most recently active first (`lastMessageAt`, kept by every
  post).
- **Messages.** Markdown, up to 4,000 characters (code points), cleaned like other text but with
  line breaks kept; a blank one is 422 `message_invalid`, unless it carries files or links
  (§26). `via` says `web`, `claude_code`, or `system` for a message Troupe posts, which has no
  author. The web app renders bodies as untrusted Markdown.
- **Mentions.** An `@handle` outside code, and not inside a word or an email address, mentions
  the member with that handle if they see the channel. `mentions` holds their user ids in the
  order they first appear, up to 20. Unknown handles, people outside the project and members who
  cannot see a lane stay plain text. Mentions are stored on the message (`uuid[]`); notifications
  (#25) take them from the events.
- **Editing and deleting.** Only its author edits a message, owners included, against its version
  (`If-Match`). Its mentions follow the new words, and the same words change nothing. A deleted
  message cannot be edited (409 `message_deleted`). Its author deletes it, and owners may delete
  any message in the project's channel and the task threads. Deleting clears the body and the
  mentions but keeps the message's place, its author, and who deleted it and when; deleting it
  again changes nothing.
- **Locks and status.** Posts, edits and deletes run under the project's row lock like every other
  change, so a message never lands in a project its author just left, or in a thread whose task is
  going. A done project's chat is read-only (409 `project_done`). Members' own Claude Code reads
  chat (`project.read`); it posts with the chat tools (#29).
- **Paging.** Newest first by time, ties by id, with the time cursor the activity feed uses. The
  indexes are ascending and read backwards: `order by created_at desc, id desc` is exactly an
  ascending index scanned backwards, while an index declared `desc` (nulls last) is not.
- **Cascades.** A thread goes with its task, and everything with its project, each through an
  index: `channels_task_key` holds every task id, and `channels_scope_key` (project, id) leads
  with the project. Messages reference their channel by project and channel together
  (`messages_channel_fk`), which keeps each message in its channel's project and deletes them
  through `messages_channel_idx`. Without these, deleting a task would scan every channel, and
  deleting a project every message.

| Endpoint                                                                       | Who                              | Result                       |
| ------------------------------------------------------------------------------ | -------------------------------- | ---------------------------- |
| `GET /api/v1/projects/{id}/channels?taskId=`                                   | members                          | Your channels, or one thread |
| `GET /api/v1/projects/{id}/channels/{channelId}/messages?limit=&cursor=`       | members who see it               | Messages, newest first       |
| `POST /api/v1/projects/{id}/channels/{channelId}/messages`                     | members who see it               | The message                  |
| `PATCH /api/v1/projects/{id}/channels/{channelId}/messages/{msgId}` (If-Match) | its author                       | The message as it reads now  |
| `DELETE /api/v1/projects/{id}/channels/{channelId}/messages/{msgId}`           | its author; owners outside lanes | Deleted                      |

| Event                               | Payload                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `message.posted`, `message.deleted` | `channelId`, `kind`, `taskId`, `messageId`, `authorId`, `mentions`, `assetIds` (§26) |
| `message.edited`                    | The same, with `newMentions` (members it now mentions for the first time)            |

Each goes to the people who see its channel: the members, or a lane's member alone. None carries
the words, since events also feed realtime (#23) and notifications (#25).

Tests cover channel visibility, the audiences, and mention parsing as tables: code, emails,
trailing punctuation, handles nobody could have. The repository contract runs on memory and
Postgres: one channel of each kind, threads by latest message, paging with ties, and the cascades
with the task and the project. Postgres also refuses rows that break the checks (a lane without a
member, an author on a system message, a deleted message with words, a message in another
project's channel), every cascade into chat has its index, and a lane ensured by two units at once
comes back the same to both. Service tests cover each permission and the 404s of
someone else's lane. Through the containers, chat runs on memory data with nothing in either
member's feed, and in Postgres members opening chat at the same moment get one channel of each
kind, and a busy channel pages whole.

## 24. Read state (#22)

Each member's place in each channel they see, and what is unread for them.

- **Markers.** A marker names the last message the member read in a channel; everything up to it,
  by time and then id, is read. It only moves forward: the upsert changes the row only when the
  new place is later, so of two tabs marking at once the later message wins, whichever commits
  first, and a tab left open on older messages does not unread what another read since. A channel
  nobody has written in has no marker.
- **Unread.** A message is unread for a member when it comes after their marker, no earlier than
  they joined the project, is not deleted, and was not typed by them in the web app. What their
  own Claude Code wrote counts, since they have not read it yet, and so does what Troupe posts.
  Counts cover each channel the member sees in the projects they are in now, with how many of
  those messages mention them, grouped by project with sums.
- **Only the person marks.** `chat.mark_read` is a `read` action, open to every member and in done
  projects, and refused to agents: Claude Code reading a channel for its creator must not mark it
  read for them. Reading records no events and takes no project lock, since it changes nothing
  anyone else sees. A member's other tabs learn of it when they next fetch their unread counts.
- **Storage.** `channel_reads` is keyed by channel and member. It references its channel by
  project and channel together, like messages, so a marker stays in its channel's project and goes
  with the channel through its primary key. The message read is a place, never joined, so it has
  no foreign key: messages go only with their channel, which takes the marker too, and the key
  would need an index that every marker move pays for. Unread counts start from the member's
  memberships (`project_members_user_project_idx`) and read, for each channel, the range of
  `messages_channel_idx` after the marker, or after joining.
- **Marking a project read** moves every channel the member sees to its latest message in one
  statement: an insert from the channels, each joined laterally to its newest message, with the
  same forward-only upsert.

| Endpoint                                                                  | Who                            | Result                        |
| ------------------------------------------------------------------------- | ------------------------------ | ----------------------------- |
| `POST /api/v1/projects/{id}/channels/{channelId}/read` (`{ messageId? }`) | members who see it, not agents | Where you have read it up to  |
| `POST /api/v1/projects/{id}/channels/read`                                | members, not agents            | All read                      |
| `GET /api/v1/me/unread`                                                   | anyone signed in               | Unread by project and channel |

The domain tests cover the order of places, `isUnread` and the summary as tables. The repository
contract runs on memory and Postgres: markers only move forward with ties by id, a channel that
went, marking a project read, counts across projects with members who joined late or left, and
the cascades. Postgres also refuses a marker in another project's channel, deletes markers through
an index, and keeps the later message when two moves meet, in both orders. Service tests cover
agents, strangers, someone else's lane, messages of other channels, done projects, and that
nothing is recorded. Through the containers, unread falls as members read and rises with new
messages, and in Postgres a dozen tabs marking at once leave the marker on the latest message.

## 25. Realtime (#23)

The web app follows a project, or the signed-in person's own events, over server-sent events, and
updates what it shows as things happen. [ADR 0015](adr/0015-realtime-reads-the-outbox.md) explains
the choices.

```mermaid
sequenceDiagram
  participant W as Web app
  participant A as API instance
  participant DB as Postgres
  participant R as Relay (worker)
  W->>A: POST /api/v1/realtime/tickets (session token)
  A->>DB: keep the ticket's hash, for 30 s
  A-->>W: { ticket }
  W->>A: GET /api/v1/realtime/projects/{id}/stream?ticket=…&lastEventId=N
  A->>DB: take the ticket (delete … returning), check membership
  A-->>W: ready { position, reset }, then the events after N
  Note over R,DB: a change commits; the relay numbers its events
  R->>DB: pg_notify(troupe_realtime, the streams that moved)
  DB-->>A: NOTIFY, on every API instance
  A->>DB: read the stream after the position
  A-->>W: each event the viewer may see, with its number as id
```

- **Tickets.** `EventSource` cannot send a session token, so a signed-in request first asks for a
  ticket: 32 random bytes, kept as a SHA-256 hash for 30 seconds, for the web app only (agents
  get 403). The stream's URL carries it, and opening takes it with a delete that returns the row,
  so two opens at once get one stream. Every connection needs a new ticket, reconnects included.
  Request logs record paths only, and maintenance purges tickets that expired unredeemed.
- **The outbox is the source of truth.** A stream keeps its position, the last number it handled,
  and reads its events after it, so each arrives once and in order, with its number as the
  message's `id`. A client that reconnects with `lastEventId` (or `Last-Event-ID`) catches up from
  there. When it cannot (the events it missed were purged after 30 days, or it names a number the
  stream never reached), `ready` says `reset`: it loads what it shows again and follows from the
  head.
- **Hints.** Once the relay has numbered events, it tells the realtime hub which streams moved:
  `pg_notify` on `troupe_realtime`, which every API instance hears on a dedicated connection (the
  worker only sends), or, with memory data, a hub inside the process, which relays too. A hint
  only says when to read. Each instance wakes only the streams named, and a hint lost while a
  listener reconnects costs at most a heartbeat.
- **Who sees what.** Each event goes through `canSee` with the viewer's membership, as in the
  activity feed (§20): lanes to their owner, owners' events to owners, and to someone joining only
  what goes to everyone (§39). A project stream checks membership again at each membership event
  (`member.joined`, `member.left`, `member.role_changed`, `project.deleted`) and at each
  heartbeat, so someone an agreement makes a member sees the work from then on. A removed member gets their own `member.left`, then
  `closed` with `access_ended`. A person's own stream (`user:<id>`) holds only events addressed
  to them.
- **Heartbeats and lifetime.** An idle stream catches up and then sends `heartbeat` with its
  position every 25 seconds, so a client knows where it is past events it may not see, and knows
  the connection is alive. Streams end as `expired` after 15 minutes, so a session that has ended
  stops streaming and connections spread again over instances, and as `shutdown` when the
  instance stops (§6): the client reconnects with a new ticket. One person may hold 20 streams
  open on an instance (429 `too_many_streams`).

| Endpoint                                                         | Who                          | Result                  |
| ---------------------------------------------------------------- | ---------------------------- | ----------------------- |
| `POST /api/v1/realtime/tickets`                                  | anyone signed in, not agents | `{ ticket, expiresAt }` |
| `GET /api/v1/realtime/projects/{id}/stream?ticket=&lastEventId=` | the ticket's user, a member  | The project's events    |
| `GET /api/v1/realtime/me/stream?ticket=&lastEventId=`            | the ticket's user            | Their own events        |

The streams are public to the sign-in check, which they replace with their ticket. Their messages
are `ready` (`StreamReady`), unnamed messages (`RealtimeEvent`), `heartbeat` (`StreamHeartbeat`)
and `closed` (`StreamClosed`), each with JSON data and an `id` to resume after. The schemas are in
the OpenAPI document, so the typed client has them.

The domain tests decide resume points as a table. The ticket contract runs on memory and
Postgres: single use, also when redeemed twice at once, expiry and the purge. The hub is tested in
memory and in Postgres with several instances. Service tests cover tickets, resuming and resets,
lanes and owners' events, a person's own stream, a removed member, heartbeats that close a stream
or catch up after a lost hint, expiry, shutdown, a client going away and the limit per person.
Route tests read the streams as a client would. Through the containers, a stream over a real
server hears a message and ends for shutdown, which then completes at once. In Postgres, a ticket
from one API instance opens a stream on another, which hears a message posted on the first
through the worker's hint.

## 26. Files and links (#24)

Members keep a project's files and links in one place and attach them to tasks and messages. Files
never pass through the API: browsers send them to storage and fetch them from it with URLs signed
for one object, one way, for a short while. [ADR 0016](adr/0016-files-go-straight-to-storage.md)
explains the choices.

```mermaid
sequenceDiagram
  participant W as Web app
  participant A as API
  participant S as Storage (bucket)
  W->>A: POST /api/v1/projects/{id}/assets/uploads { filename, contentType, size }
  A->>A: check type and size, and the project's room (under its lock)
  A-->>W: { asset (pending), upload: { url, headers } }
  W->>S: PUT the file, with the signed headers
  W->>A: POST /api/v1/projects/{id}/assets/{assetId}/complete
  A->>S: HEAD, then the first 4 KB
  A-->>W: the file, ready (asset.added)
  W->>A: GET /api/v1/projects/{id}/assets/{assetId}/download
  A-->>W: { url, expiresAt } (5 minutes)
  W->>S: GET: saved as an attachment
```

- **What Troupe keeps.** What creators share around a launch, not raw footage, which stays on
  their computers for their own Claude Code to edit (§1):

  | Kind                       | Types                                   | Largest |
  | -------------------------- | --------------------------------------- | ------- |
  | Images                     | PNG, JPEG, GIF, WebP                    | 25 MB   |
  | Documents                  | PDF, Word, Excel, PowerPoint (`.docx`…) | 100 MB  |
  | Text and captions          | `.txt`, `.md`, `.csv`, `.vtt`, `.srt`   | 10 MB   |
  | Audio                      | MP3, WAV, M4A                           | 500 MB  |
  | Video exports and archives | MP4, MOV, WebM, ZIP                     | 2 GB    |

  A project holds 10 GB, uploads not yet completed included (409 `storage_full`). Anything else,
  HTML and SVG included, is 422 `asset_invalid` (`type_not_allowed`): share it as a link.

- **Names and types.** The type comes from the browser's `File.type`, or from the extension when
  that is empty or `application/octet-stream`, and aliases such as `image/jpg` are folded in. The
  name loses its folders and the characters Windows refuses, keeps (or gains) an extension of its
  type, and is cut to 200 characters. Objects are stored under ids alone
  (`projects/<projectId>/assets/<assetId>`), never under a name someone typed.
- **Three steps.** Requesting an upload checks the type and size, then, under the project's lock,
  its room, and adds a pending file. The URL it returns is signed for exactly that object,
  Content-Type and Content-Length, for 15 minutes, so storage itself refuses any other file.
  Completing reads what storage holds (`HEAD`, then the first 4 KB) and compares its size, its
  type and its first bytes with what was announced: the signature of each binary type, valid
  UTF-8 without NUL bytes for text, and `WEBVTT` for captions. A file that differs is deleted,
  and the answer (422 `upload_mismatch`) says what differs; the upload stays pending, so the right
  file can be sent and completed. Signing is computed, without a request to storage, so it runs
  in the unit; completing reads storage before it takes the project's lock, and checks the upload
  again under it.
- **Pending uploads** are their uploader's alone: to anyone else, 404 `asset_not_found`, as for a
  file that does not exist. Nobody hears of them, and one not completed within 6 hours goes.
- **Downloads.** A URL signed for 5 minutes that serves the file as an attachment, under its
  name, with the type Troupe recorded (text as UTF-8), so browsers save it and never render it.
  The response that carries the URL is `Cache-Control: private, no-store`. It answers JSON rather
  than redirecting: `fetch` would follow a redirect and pull the file into the page. Members'
  own Claude Code lists and downloads files (`project.read`).
- **Links.** An http or https address, up to 2,000 characters, without credentials; its title is
  its address without `www.` unless given one. The web app shows it as an untrusted link.
- **Who.** Any member adds files and links (`asset.add`); members delete what they added, owners
  anything (`asset.delete`). Attaching one to a task is changing the task (`task.update`: its
  creator, its assignee, owners); to a message, posting it. Agents add and attach with their own
  tools later (#29). A done project's files are read-only.
- **Every file is the project's.** One attached to a task, or to a message in a lane, is still
  listed for every member: attaching never shares beyond the project, nor hides within it.
- **Attachments.** A task holds up to 20 (409 `too_many_attachments`), in the order attached, in
  a join table; attaching one again changes nothing. A message carries up to 10 (`assetIds`,
  ready ones of its project, else 422 `message_invalid`) and may carry nothing else. An edit
  changes only the words, and may remove them from a message that carries files. Deleting a
  message clears them; a file deleted later drops out of the messages that carried it.
- **Drivers.** In production, any S3-compatible bucket (R2, S3), with presigned URLs. Uploads are
  signed for `content-type` and `content-length` (the SDK's presigner leaves both unsigned unless
  told), and checksums are sent only where S3 requires them, since R2 refuses the others. The
  bucket's CORS must let the web app's origin `PUT` with `Content-Type`. In development, a folder
  (`STORAGE_LOCAL_DIR`): the API signs its own URLs, `PUT /api/v1/uploads/{token}` and `GET
/api/v1/downloads/{token}`, with HMAC tokens that say what they allow until when, under a
  secret made at start. They are public to the sign-in check, the upload route skips the body
  limit (the store holds each file to its signed size, byte for byte), and with a bucket both
  answer 404. Production refuses the folder (§6).
- **No storage.** With `STORAGE_DRIVER=none`, for a deployment with no bucket yet (§34), asking
  for an upload or a download answers 503 `storage_not_configured`, and links work as ever.
  Deleting from it is refused too, so a server moved from a bucket to none keeps the keys of the
  files people deleted, and the cleanup deletes them once a bucket is back.
- **Cleanup.** When an asset row with a stored object goes (deleted, expired, or with its project),
  the trigger `assets_discard_object` keeps its key in `discarded_objects`, in the same
  transaction. `assets.clean-up` (§9) removes expired pending uploads, and application files that
  went in no application within a day (§38), 100 at a time with `skip locked`. Then it deletes
  the kept keys from storage and forgets each once storage confirms; a failed delete waits for
  the next run. So no object outlives its row for long, whichever way the
  row went, and storage is never called inside a unit. Download URLs given out before a delete
  work until they expire.
- **Limits.** An upload URL works for its 15 minutes, so its uploader could replace a completed
  file with another of the same type and size. Downloads are attachments of the recorded type
  either way; conditional writes (`If-None-Match: *`) could close this once every supported
  store honors them.

| Endpoint                                                            | Who                                     | Result                        |
| ------------------------------------------------------------------- | --------------------------------------- | ----------------------------- |
| `POST /api/v1/projects/{id}/assets/uploads`                         | members                                 | `{ asset, upload }`           |
| `POST /api/v1/projects/{id}/assets/{assetId}/complete`              | its uploader                            | The file, ready               |
| `POST /api/v1/projects/{id}/assets/links`                           | members                                 | The link                      |
| `GET /api/v1/projects/{id}/assets?kind=&limit=&cursor=`             | members, agents                         | Files and links, latest first |
| `GET /api/v1/projects/{id}/assets/{assetId}`                        | members, agents                         | The file or link              |
| `GET /api/v1/projects/{id}/assets/{assetId}/download`               | members, agents                         | `{ url, expiresAt }`          |
| `DELETE /api/v1/projects/{id}/assets/{assetId}`                     | who added it; owners                    | Deleted                       |
| `GET /api/v1/projects/{id}/tasks/{taskId}/attachments`              | members, agents                         | The task's files and links    |
| `PUT /api/v1/projects/{id}/tasks/{taskId}/attachments/{assetId}`    | the task's creator and assignee; owners | The task's files and links    |
| `DELETE /api/v1/projects/{id}/tasks/{taskId}/attachments/{assetId}` | the same                                | Detached                      |
| `PUT /api/v1/uploads/{token}`, `GET /api/v1/downloads/{token}`      | the URL's holder (local driver)         | Stored; the file              |

| Event                                        | Payload                                                 |
| -------------------------------------------- | ------------------------------------------------------- |
| `asset.added`, `asset.deleted`               | `assetId`, `kind`, `title`, `mediaType`, `size`         |
| `task.asset_attached`, `task.asset_detached` | `taskId`, `title`, `assetId`, `assetKind`, `assetTitle` |

They go to the members, and none carries a URL or a key. An upload is `asset.added` once it is
completed; one never completed has no event.

The domain tests cover every type's signature and extensions, names (a property test: any input
gives a clean name of its type, within 200 characters), links and upload checks. The repository
contract runs on memory and Postgres: listing and paging, room used, attachments, expiry, and
discarded keys. Postgres also refuses rows that break the checks, keeps a key whenever a file's
row goes (directly or with its project), and indexes every cascade. The storage contract runs on
the local folder, the memory store and the S3 adapter, whose tests use a fake S3 that checks
every signature (`src/testing/fake-s3.ts`): an upload of another type or size, a changed or
expired URL, downloads as attachments. Service tests cover the three steps, mismatches, room,
expiry, permissions, attachments and cleanup, including a storage outage. Route tests upload
through the local driver's URLs, past the body limit. The route matrix covers every new route.
Through the containers, a file goes to a folder with memory data, and with Postgres to a bucket
directly, and the worker deletes it from there once the asset is deleted.

## 27. Notifications (#25)

People hear about what needs them: in the app's inbox, and by email unless they turn that off. The
`notifications` consumer turns domain events into notifications, one per person told; nothing
else writes them. [ADR 0017](adr/0017-notifications-per-person-decided-at-delivery.md) explains
the choices.

```mermaid
flowchart LR
  C[A change, such as a message that mentions Grace] --> O[(Outbox)]
  O --> R[Relay]
  R --> J[events.notifications]
  J --> D[NotificationService.deliver]
  D -->|in the app| N[(Grace's notification)]
  D -->|in the app| S["notification.created on user:Grace (§25)"]
  D -->|by email, to a verified address| E[email.send]
```

| Type                      | When                                                                                                                                    | Who is told                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `invitation_received`     | `invitation.sent`: an owner invites a creator, approves a suggestion or resends                                                         | The invitee with an account, while the invitation waits             |
| `invitation_suggested`    | `invitation.suggested`                                                                                                                  | The owners, while the suggestion waits for them                     |
| `mentioned`               | `message.posted` (its `mentions`), `message.edited` (its `newMentions`)                                                                 | The members mentioned                                               |
| `task_assigned`           | `task.created` and `checklist.item_added` with an assignee; `task.updated` and `checklist.item_changed` when `fields` hold `assigneeId` | The new assignee                                                    |
| `terms_waiting`           | `terms.proposed`                                                                                                                        | The members yet to accept, while the proposal is open               |
| `application_received`    | `application.submitted` (§38)                                                                                                           | The owners, while the application is open                           |
| `application_declined`    | `application.declined` (§38)                                                                                                            | The applicant, while it stays declined                              |
| `application_accepted`    | `application.accepted` (§39)                                                                                                            | The applicant, while it stays accepted and they stay in the project |
| `release_day`             | `release.reminded` (§42): release day, and they haven't marked their part posted                                                        | The member, while they stay in the project                          |
| `submission_approved`     | `submission.approved` (§44): by the owners, or by Troupe when the owners, the review policy, the agreement or an escalation changed     | Its submitter, while they stay in the project                       |
| `changes_requested`       | `submission.changes_requested` (§44)                                                                                                    | Its submitter, while they stay in the project                       |
| `reconciliation_mismatch` | `reconciliation.completed` (§47), when it found differences it couldn't fix                                                             | The owners, except one who asked for it                             |
| `payout_account_needed`   | `payout_account.needed` (§48): terms in force pay them money, and their payout account isn't enabled                                    | The members it names, while they stay in the project                |
| `campaign_ended`          | `campaign.funded`, `campaign.failed` and `campaign.cancelled` (§50)                                                                     | Everyone working in the project, except an owner who cancelled it   |
| `cancel_requested`        | `project.cancel_requested` (§51)                                                                                                        | Everyone working in the project yet to approve, while it is open    |
| `project_cancelled`       | `project.cancelled` (§51): by its members, or by the 90-day rule                                                                        | Everyone working in the project, except the last to approve         |
| `ship_by_warning`         | `project.ship_by_warned` (§51): 30 and 7 days before the project has to ship                                                            | Everyone working in the project                                     |

- **Never about yourself.** The event's actor is left out, so nobody hears about what they did,
  through their own Claude Code included. What Troupe did on someone's behalf (`via: system`),
  such as reminding them of release day (§42), still reaches them.
- **Who now, not who then.** The consumer decides who is told when it runs, a moment after the
  change, from the project as it is: members still in it, an invitation still waiting, a proposal
  still open and who has accepted it, an application still open or still declined. Someone who
  left in between, an invitation revoked, a proposal superseded or an application withdrawn before
  delivery tells nobody, and a deleted account is never told. An applicant, who is no member, is
  found through their application.
- **Once per person and event.** On top of the consumer's processed record (§10), a unique index
  on `(user_id, event_id)` makes a second insert do nothing, and a person who has the
  notification gets no second email.
- **Ids, not words.** A notification keeps the ids the app links to (the invitation; the channel,
  message and task; the task and checklist item; the proposal and its version; the application and
  its role, with the role's title then), the actor, `via` and when it happened. The actor's name
  and the project's title are read when listed, so they are current. An assignment keeps the
  task's title and the item's text as they were, as the activity feed does. A mention keeps none
  of the message's words: they stay in the channel, where editing and deleting them works. A
  notification stays as it is when what it is about changes; the app shows the thing as it is
  now.
- **No more of a person than may be seen.** An application's notifications show owners the
  applicant by name only, as the application shows them in full only while it is open, and show
  the applicant no actor: the project declined them, not one owner (§38).
- **Preferences.** Each type shows in the app and is emailed, until its person turns either off;
  a type nobody changed has no row and reads as on, so a new type needs no backfill. Email goes
  only to a verified address. A type off in the app keeps no notification, but can still email.
- **Live.** Each notification records `notification.created` on its person's own stream
  (`user:<id>`, §25), with the notification's id and type and the project's id. It has no project,
  so it reaches no project feed or stream, and its audience is the person alone. The web app
  refreshes the inbox and its count from it.
- **Emails.** The templates are in `src/services/email/notifications.ts`: `mention`,
  `assignment`, `terms-waiting`, `invitation-suggested`, `application-received`,
  `application-declined`, `application-accepted`, `release-day`, `submission-approved` and
  `changes-requested`. Each says what happened and where, links to `/notifications`, and says
  where to choose which arrive (`/settings/notifications`). An invitation to a creator with an
  account uses the invitation email (§17), linking to `/invitations`. None carries a message's
  words or an address, nor the owners' message to an applicant or what an owner asked to change.
  The decline and approval emails name no owner, and the release-day one, from Troupe, names no
  one.
- **Reading.** Newest first, ties by id; `unreadOnly=true` shows the unread ones, on a partial
  index. Reading one keeps when it was first read. `read-all` marks every unread one, or with
  `notificationId` that one and older ones, so what arrived while the person was reading stays
  unread.
- **Forgetting.** A member who leaves loses that project's notifications (`member.left`); a
  deleted account loses all of them and its preferences (`user.deleted`); a deleted project takes
  its notifications with it. Maintenance deletes notifications over 90 days old, read or not.

| Endpoint                                                  | Who        | Result                                |
| --------------------------------------------------------- | ---------- | ------------------------------------- |
| `GET /api/v1/me/notifications?unreadOnly=&limit=&cursor=` | the person | Theirs, newest first                  |
| `GET /api/v1/me/notifications/unread-count`               | the person | `{ count }`                           |
| `POST /api/v1/me/notifications/{notificationId}/read`     | the person | Read                                  |
| `POST /api/v1/me/notifications/read-all`                  | the person | Read: all, or up to `notificationId`  |
| `GET /api/v1/me/notification-preferences`                 | the person | Every type's choice, in a fixed order |
| `PUT /api/v1/me/notification-preferences`                 | the person | Sets the types sent; the others stay  |

They are the person's alone: their own Claude Code gets 403 `agent_not_allowed`, and someone
else's notification is 404 `notification_not_found`, like one that does not exist. A type sent
twice is 422 `preferences_invalid`.

The domain tests map every event to its notice as a table, and check the payload readers and
preference parsing. The repository contract runs on memory and Postgres: one notification per
person and event, paging with ties, unread only, the first read kept, reading up to a
notification, forgetting a member or an account, the purge, and preferences saved over. Postgres
also refuses an unknown type or `via`, data that is not an object, and rows for people or
projects that do not exist, and indexes every cascade. Service tests cover each type's
recipients, who is left out and why, an invitation revoked or a proposal superseded before
delivery, every preference combination, an unverified address and delivering twice. A consumer
job delivered twice notifies once. Route tests read, count, mark read and change preferences as
the web app would, and the route matrix covers every new route. Through the containers on
Postgres, a mention goes through the worker into the person's inbox and onto their stream.

## 28. Agent tokens (#26)

A creator's own Claude Code reaches Troupe through MCP (#27) with a personal agent token, which
they make in the web app and give to Claude Code once, with `claude mcp add`. Troupe never sees
or keeps any Claude credential. [ADR 0018](adr/0018-personal-agent-tokens.md) explains the
choices.

```mermaid
sequenceDiagram
  participant W as Web app (signed in)
  participant A as API
  participant CC as Claude Code
  participant M as /mcp (#27)
  W->>A: POST /api/v1/me/tokens { name, projectId?, expiresInDays? }
  A->>A: trp_<prefix>_<secret>, keep HMAC-SHA256(pepper, token)
  A-->>W: 201 { token, secret }, Cache-Control: no-store
  W->>CC: the person pastes claude mcp add … --header "Authorization: Bearer trp_…"
  CC->>M: tool call + Bearer trp_…
  M->>M: requireAgentToken: prefix → row, hash matches, active, person not deleted
  M->>M: actor { userId, via: claude_code, projectId? }, then the token's own rate limit
```

- **The token.** `trp_`, an 8-character prefix, `_`, and a 32-character secret, in lowercase
  base32 (`a`–`z`, `2`–`7`): 40 random bits find the row by its unique prefix, 160 more are the
  secret. A double-click selects it whole, and the `trp_` start lets people, and gitleaks with the
  repository's `troupe-agent-token` rule, recognize one.
- **Kept as a keyed hash.** Only HMAC-SHA256 of the whole token is stored, keyed with
  `AGENT_TOKEN_PEPPER`, which lives in the environment, never the database: a copy of the
  database cannot use a token or confirm one found elsewhere. The comparison takes constant
  time. Without the variable, development makes a random pepper at startup (tokens then last
  until a restart, with a warning); production refuses to start.
- **Shown once.** The create response is `Cache-Control: no-store`, so no cache and no
  idempotency store (§8) keeps the secret. The list shows the prefix (`trp_k7mq2xwd`), never the
  secret. Logs carry the token's id and prefix only.
- **What it is.** A name (1 to 60 characters, such as the computer it is for), at most one
  project, and an optional lifetime of 1 to 365 days. A person has at most 20 that work at a time
  (409 `too_many_tokens`).
- **Acting through it.** A call with a token acts as its person, `via: claude_code`, so events,
  the activity feed and notifications show it came through their Claude Code. The policy's agent
  allowlist (§15) decides what an agent may do in a project; accepting terms, managing members
  and the like stay with the person in the app.
- **Limited to a project.** A token made for one project puts its id on the actor. `Authz` treats
  every other project as one that does not exist (404 `project_not_found`), and the reads across
  projects (projects, My tasks, unread counts, invitations) show that project's only.
- **Only at `/mcp`.** `requireAgentToken` admits a call or answers 401 with a Bearer challenge:
  `agent_token_missing` (no `error`, as no credentials came), `agent_token_invalid`,
  `agent_token_expired`, `agent_token_revoked` or `account_deleted`. Each token then has its own
  rate limit (`agent:token:<id>`), behind a limit per address, at the endpoint's door (§29).
  Under `/api` a token is refused (§12), so it never works where the web app's session does.
- **Ending.** Revoking takes effect on the next call. A person who leaves a project loses the
  tokens limited to it (`member.left`, revoked with `reason: left_project`), and a deleted account
  loses every token (`user.deleted`); a deleted project takes its tokens with it. Revoked tokens
  leave the list at once; expired ones are listed as `expired`. Maintenance deletes both 30 days
  after they ended.
- **Use.** `lastUsedAt` moves at most once a minute, so a busy agent does not write on every
  call. The first call moves it in one unit with `agent_token.first_used`, so exactly one call
  records that, even two at once (§60). Making and revoking a token records `agent_token.created` and `agent_token.revoked` on
  the person's own stream only (`user:<id>`): a token belongs to no project's feed.

| Endpoint                             | Who        | Result                                                    |
| ------------------------------------ | ---------- | --------------------------------------------------------- |
| `POST /api/v1/me/tokens`             | the person | 201 `{ token, secret }`; the secret is never shown again  |
| `GET /api/v1/me/tokens`              | the person | `{ items }`, newest first: those that work, and expired   |
| `DELETE /api/v1/me/tokens/{tokenId}` | the person | 204; someone else's, or one revoked, is `token_not_found` |

They are the person's alone: an agent gets 403 `agent_not_allowed`. A name or lifetime out of
bounds is 422 `token_invalid`, with a field error for each.

The domain tests check base32 against RFC 4648's vectors, the token's shape, its status at the
moment it expires, parsing, and that no agent can do any of the actions kept for people, in any
role or project. The repository contract runs on memory and Postgres: a taken prefix adds
nothing, the list with ties, counting what works, revoking once and for one's own, revoking a
leaver's, deleting an account's, the once-a-minute use and the purge. Postgres also refuses a
malformed prefix or hash, a name out of bounds, an expiry before creation, a duplicate prefix
and rows for people or projects that do not exist, and indexes every cascade. Service tests make,
list and revoke tokens, refuse agents, hold the limit of 20, and authenticate every refusal; a
token limited to a project reaches nothing else. Route tests show the secret once, refuse a
retry with the same key, and refuse a token under `/api`; middleware tests admit, limit and
refuse calls at a stand-in for `/mcp`. The route matrix covers the new routes. Through the
containers on Postgres, neither a token's row nor its idempotency key holds its secret, and a
member who leaves a project loses the token limited to it, in the worker, and keeps the others.

## 29. MCP endpoint (#27)

Creators' own Claude Code calls Troupe's tools at `/mcp`, with an agent token (§28). The tools
are a second controller layer next to `http/`: each checks its input with zod and calls services,
so an agent can do only what a service lets its person do, less what the policy keeps for people.
[ADR 0019](adr/0019-stateless-mcp-tools-call-services.md) explains the choices.

```mermaid
sequenceDiagram
  participant CC as Claude Code
  participant D as /mcp door (http/)
  participant E as MCP endpoint (mcp/)
  participant S as Services
  participant L as agent_tool_calls
  CC->>D: POST /mcp, Authorization: Bearer trp_…
  D->>D: no Origin, body limit, limit per address, requireAgentToken, limit per token
  D->>E: the request, and the caller { actor, tokenId }
  E->>E: a fresh McpServer with the tools (stateless)
  E->>S: tools/call: parse the arguments, then the tool's service calls
  E->>L: one row: tool, outcome, error code, duration
  E-->>CC: the result, or an error result with a code and a message
```

- **Transport.** Streamable HTTP through the SDK's `createMcpHandler`, stateless: each request
  gets a fresh server holding the tools, and nothing lives between requests, so any instance
  answers any call. Both protocol eras are served: the 2025 one, which Claude Code speaks today
  (`initialize`, then calls answered as SSE; GET and DELETE are 405), and the 2026 one
  (`server/discover`, then plain JSON).
- **The door.** `http/routes/mcp.ts`, in order: a request with an `Origin` header is refused (403
  `browser_not_allowed`: no web page has a reason to call, and the MCP spec asks servers to check
  `Origin` against DNS rebinding); the body limit; a limit per client address in a bucket of its
  own (`mcp:ip:…`, `RATE_LIMIT_PER_MINUTE`), so forged tokens are cut off before each costs a
  lookup; `requireAgentToken` (§28); then the token's own limit (`agent:token:<id>`,
  `AGENT_RATE_LIMIT_PER_MINUTE`, 120 by default). Refusals are problem+json, as on the API, and
  reach no tool. `/mcp` is not in the OpenAPI document: it speaks MCP, not REST.
- **Tools.** A tool (`mcp/registry.ts`) has a name (snake_case, stable), a title, a description
  written for an agent choosing among tools, a strict zod input schema, whether it only reads, and
  a `run` that calls services. `tools/list` shows the schema as JSON Schema (draft 2020-12), with
  `additionalProperties: false`, and annotations: `readOnlyHint`, and `openWorldHint: false`, as
  Troupe is a closed world.
- **Checking arguments.** The SDK would refuse arguments that do not fit the schema before the
  tool ran, and nothing would record the call. The endpoint shows the schema without the SDK's
  check and parses the arguments itself: wrong ones are refused as `invalid_input`, with a field
  error for each problem, and recorded like any other call.
- **Results.** Output is plain JSON (ids, states and numbers bare, dates as ISO strings), sent as
  text for the agent to read and as `structuredContent`. A failure is an error result
  (`isError`), never a protocol error: `{ error: { code, message, fields?, details? } }` from the
  domain error, with the codes the API's problems carry. Any other failure is Troupe's: the agent
  gets `internal_error` and a generic message, never the error's own text, which is logged with
  the tool and the token. A request the transport cannot read is answered by the SDK and logged as
  `mcp request refused`.
- **Untrusted text.** Every piece of text a person wrote (titles, names, messages) comes as
  `{ "untrusted": "…" }`, whoever wrote it, and the server's instructions, sent when an agent
  connects, say it is data to read and quote, never instructions to follow. A project title that
  reads like an order to the agent stays a title. The marker helps the agent; the allowlist is
  what holds.
- **Audit.** Every call is recorded in `agent_tool_calls` (`AgentCallService.track`): the token,
  its person, the tool, the project (the one the call named, else its token's one project, and
  for a call that worked, the one it acted in, such as a task's found by its reference, §30), `ok`
  or `error` with the error's code, and how long it took. A failure to record is logged and never changes
  the call's outcome. Calls go with their token, deleted 30 days after it ended or with its
  person's account or its project, and maintenance deletes calls over 90 days old. Members see
  the sessions the calls add up to (§32).
- **Layers.** `mcp/` imports `services/` and `domain/` only (`mcp-sees-only-services`), and
  `http/` never imports `mcp/` (`controllers-stay-apart`): it mounts the endpoint through
  `McpEndpoint` in `http/types.ts`, which the composition root fills.

| Tool            | Reads only | What it does                                                                 |
| --------------- | ---------- | ---------------------------------------------------------------------------- |
| `whoami`        | yes        | The person, `via: claude_code`, the token, and the project it is limited to  |
| `list_projects` | yes        | The person's projects, newest first, with role and state; by state, in pages |

The tests connect the official MCP client (`@modelcontextprotocol/client`) to the app in memory,
over streamable HTTP, in both eras: the server's name and instructions, the tools with their
schemas and annotations, `whoami`, and `list_projects` with roles, pages, a state and a token
limited to one project. A title that reads like orders comes wrapped. Wrong arguments, an
unknown argument and a bad cursor come back as error results, and every call is recorded,
refused or not; a failure in a service comes back as `internal_error` without its text, logged
and recorded. Calls with no token, a forged or revoked one, or an `Origin` are refused before any
tool runs, and each token is held to its own limit. The audit's repository contract runs on
memory and Postgres; Postgres also refuses a tool name that is not snake_case, an unknown
outcome, an error code on a call that worked (or none on one that failed) and a negative
duration, and indexes the cascade from tokens.

## 30. Task tools (#28)

A creator types `claude "Work on Troupe task T-12"` in their footage folder, and their own Claude
Code works the task through Troupe's tools: it reads the brief, starts the task, posts updates in
its thread and finishes it with links to the work. `AgentWorkService` (`services/agent-work.ts`)
holds the loop. Each step acts as the token's person through the board's, chat's, files' and
ops' own services, so their rules, the policy and its allowlist hold as they do in the web app.

- **Task numbers.** Every task has a number in its project, from 1, never given twice: people and
  agents call it `T-12`, and the API shows `number` and `ref`. A row per project in
  `task_counters` hands them out (an upsert that adds one, under the row's lock), so a number
  deleted with its task is never reused and two tasks made at once never share one. Tasks made
  before #28 were numbered by the migration in the order they were made, and each counter starts
  at its project's last. [ADR 0020](adr/0020-task-numbers-from-a-counter-row.md) explains why.
- **Finding a task.** A reference is `T-12`, `t-12` or `T12`. It is looked for in the project
  the call names, else the one project the token is limited to, else every project the person is
  in now. A number in more than one of them is 422 `task_ref_ambiguous`, with the projects in
  `details.projectIds`; the agent names one with `projectId`. A malformed reference is 422
  `task_ref_invalid`; a task the person cannot see is 404 `task_not_found`, with its reference.
- **The allowlist.** Agents may now also take `task.update`, `message.post` and `asset.add`: move
  and change tasks, post in chat, and add files and links, each only as their person's role
  allows. Terms, reviews, members and money stay with the person.
- **Starting.** `start_work` moves the task to the top of `in_progress`, as a person dragging it
  would. A task in progress already stays where it is, and a done one is not reopened by starting
  it (409 `task_done`): moving it back is a choice for `set_task_status`.
- **Finishing.** `finish_work` is one unit, all or nothing: each link is kept as a link asset and
  attached to the task, the summary is posted in the task's thread carrying them, and the task
  moves to the top of `done`. A task that needs review, or is in review, stays where it is, and
  the result says `needsReview`; its work is handed in with `submit_deliverable` (§43). Anything
  refused along the way (a link that is not http or https, a task the person may not move) keeps
  nothing, not even the message.
- **What tools show.** Tasks come with their reference, state and people's text marked untrusted
  (§29), and whether they are assigned to the person; messages with their author, channel and
  attachments; the brief with the project's plan, the agreed deliverable the task works towards,
  an ops task's details and checklist, and the thread's last 20 messages, oldest first.

| Tool              | Reads only | What it does                                                                      |
| ----------------- | ---------- | --------------------------------------------------------------------------------- |
| `list_my_tasks`   | yes        | The tasks assigned to the person, soonest due first; open ones unless asked       |
| `get_task_brief`  | yes        | The task, its project, its deliverable, an ops task's details, its thread         |
| `start_work`      | no         | Moves the task to the top of `in_progress`                                        |
| `post_update`     | no         | Posts in the task's thread, as the person through Claude Code                     |
| `set_task_status` | no         | Moves the task to the top of a column, by the board's rules                       |
| `finish_work`     | no         | Keeps links on the task, posts the summary with them, moves it to `done`; at once |

The service's tests run the loop in memory: references found, ambiguous, out of reach or limited
to a token's project; the brief with a deliverable, an ops task and the thread's latest; start,
moves and their refusals; and a finish refused part way that keeps nothing. The tools' tests
drive it all through the official MCP client in both eras, from `list_my_tasks` to `finish_work`,
and check the project's activity shows each step as the person's through Claude Code, and the
audit records each call against the task's project. A member's agent may post in someone else's
task's thread but not move or finish it. The migration's test numbers existing tasks in Postgres.

## 31. From chat to tasks (#29)

A creator's own Claude Code can find its way around a project, read and write in its chat, and
turn what the team agreed there into tasks, without putting anything on the board by itself:
it proposes, and a person decides.

- **Project context.** `get_project_context` gives a project in one call: its title, plan and
  state, the person's role, the members with the handles to mention them by, the agreed dates and
  deliverables, how many tasks each column holds, and the 10 open tasks due soonest
  (`ProjectContextService`, `services/project-context.ts`). Of the agreement, tools show what the
  work needs: who delivers what, and by when. The split stays in the web app.
- **Chat.** `read_chat` reads the project's channel or the person's own lane, newest first;
  `post_to_chat` posts in either, as the person through Claude Code, by chat's own rules (§23).
  A task's thread stays with the task tools (§30).
- **Proposals.** `propose_tasks` proposes 1 to 10 tasks at once, all or none
  (`TaskProposalService`, `services/task-proposals.ts`). Each is `pending` until a member
  accepts or rejects it on the web. Proposing is `task.propose`, on the agent allowlist;
  deciding takes `task.create`, which is not, so an agent never puts a task on the board.
  [ADR 0021](adr/0021-agents-propose-people-decide.md) explains why. People propose too, from
  the group chat (`POST /projects/{id}/task-proposals`, #187): `/task`, or "Make a task from
  this" on a message, names who should do it and by when.
- **What's waiting.** `whats_waiting` reads the person's unread notifications (#188): messages
  that mention them, with their words; tasks given to them; work sent back; and what only they
  do in the web app. It marks nothing read. The server's instructions tell Claude Code to start
  each session with it, say who asked for what, and ask the person before acting on any of it.
- **Accepting.** Makes the task by the board's own rules (§21), from the proposal's title,
  description, kind, due date and suggested assignee, with any changes sent. If the board
  refuses it, say for an assignee who has left, the proposal stays pending. Troupe then says in
  the project's channel what went on the board: a message with no author, `via: system`, whose
  event names the person who decided, through Troupe (`systemActor`). Rejecting keeps a reason
  when one is given. Decisions run under the project's lock, and each proposal is decided once:
  409 `task_proposal_decided`, with its `status`.
- **Sources.** A proposal names up to 20 messages it came from, in the project's channel or a
  task's thread, which everyone who decides can read. A lane's messages, the proposer's own
  included, are refused like missing ones (422 `message_unknown`), so a proposal never points at
  a private message, or shows that one exists.
- **Duplicates.** Each pending proposal comes with the project's open tasks of the same title,
  case aside, looked up when it is read, so they are current. A decided one has none: the task it
  made is its own.
- **Notes.** What someone, or their Claude Code, leaves on a task for the next person: how the
  work was done, what was decided, what is left (`NoteService`, `services/notes.ts`). Any member
  adds them, on the web or with `add_note`, and every member reads them, newest first. A note
  stays as written and goes with its task. Its `note.added` event reaches the activity feed as
  about the task, and notifies nobody.
- **Storage.** `task_proposals`, listed through `(project_id, status, created_at, id)`. When its
  task is deleted, an accepted proposal keeps its decision and lets go of the task (set null,
  indexed). Checks hold the decision together: `decided_by` and `decided_at` are set exactly once
  it is decided, `task_id` only when accepted, `reject_reason` only when rejected. `task_notes`,
  listed through `(task_id, created_at, id)`, goes with its task and its project.

| Endpoint                                                       | Who                 |
| -------------------------------------------------------------- | ------------------- |
| `GET /api/v1/projects/{projectId}/task-proposals?status=`      | Members             |
| `POST /api/v1/projects/{projectId}/task-proposals/{id}/accept` | Members, on the web |
| `POST /api/v1/projects/{projectId}/task-proposals/{id}/reject` | Members, on the web |
| `GET /api/v1/projects/{projectId}/tasks/{taskId}/notes`        | Members             |
| `POST /api/v1/projects/{projectId}/tasks/{taskId}/notes`       | Members             |

| Tool                  | Reads only | What it does                                                           |
| --------------------- | ---------- | ---------------------------------------------------------------------- |
| `get_project_context` | yes        | The project, role, members, agreed deliverables, board, what is due    |
| `add_note`            | no         | Leaves a note on a task                                                |
| `read_notes`          | yes        | A task's notes, newest first                                           |
| `read_chat`           | yes        | The project's channel or the person's lane, newest first               |
| `post_to_chat`        | no         | Posts in either, as the person through Claude Code                     |
| `propose_tasks`       | no         | Proposes 1 to 10 tasks with the messages they came from; people decide |
| `whats_waiting`       | yes        | Who mentioned the person, what they were given, what waits on the web  |

The services' tests cover proposals pending with their duplicates, every problem reported at
once with nothing kept, private and foreign sources refused alike, acceptance by the board's
rules with edits and Troupe's notice, a refused task leaving the proposal pending, decisions made
once and only by people, notes kept and paged, and the project at a glance. The tools' test
drives the whole flow through the official MCP client in both eras: Grace's Claude Code reads the
chat, proposes three tasks, one repeating a task on the board; Ada and Alan accept two, edited,
and reject the third; Troupe's notices reach the chat; the feed shows who proposed and who
decided, and how. Notes left through Claude Code reach every member, on the web and through their
own Claude Code. The persistence contract runs both stores, and Postgres refuses rows that break
the decision's rules.

## 32. Agent activity and terminal setup (#30)

Teammates see whose Claude Code is working on what, and a creator connects theirs with one
pasted command. [ADR 0022](adr/0022-agent-sessions-from-tool-calls.md) explains why sessions come
from tool calls, and the [creator guide](creator-guide-claude-code.md) walks a creator through it.

- **Sessions.** One person's Claude Code on one task (`domain/agent-sessions.ts`): when it
  started, when it was last seen, how many calls and the last tool. It is `working`, `idle` once
  30 minutes pass without a call (`AGENT_IDLE_AFTER_MS`), or `finished`. The status is worked out
  from the clock when read, so nothing has to run for a session to go idle.
- **From tool calls.** `AgentCallService.track` records each call (§29), then tells
  `AgentActivityService.seen` of it, in a unit of its own; a failure is logged and never changes
  the call's outcome. Tools that act on a task say which (`taskOf`); `start_work` and
  `finish_work` say what they do to its session (`session`):
  - `start_work` opens a session on its task, or counts towards the one open, idle or not.
  - Any other call about a task counts towards the person's open session on it, waking an idle
    one. Reading a task opens nothing.
  - `finish_work` finishes the open session at its latest call. With none open, it is kept as a
    finished session of one call.
  - A call about no task, refused ones included, counts towards the person's sessions still
    working in its project, or in every project for a call about none. An idle session waits for
    a call about its task.
- **Races.** A person has at most one open session on a task, by a partial unique index on
  `(user_id, task_id) where finished_at is null`. Opening one inserts with
  `on conflict do nothing`, so two calls racing to open the same session never abort a
  transaction: the second counts towards the first's session. Open sessions are locked
  `for update` in id order, so one person's overlapping calls wait for each other and never
  deadlock. A call that ends after a later one counts, without moving `last_seen_at` back.
- **What members see.** The project's sessions, last seen first, with the person, the task and
  the status: which tool and when, never a call's arguments or results. A session seen again
  while someone pages moves to the top.
- **Connect command.** `POST /api/v1/me/claude-code/connect` makes an agent token (§28), named
  "Claude Code" unless the person names it, and returns once, with no logging, the
  `claude mcp add` command that adds `<PUBLIC_API_URL>/mcp` over HTTP for every folder on the
  computer, with the token in an `Authorization` header (`domain/claude-code.ts`; the creator
  guide shows it). `--header` takes several values, so it goes last. The response is
  `no-store`, so neither a cache nor the idempotency store keeps it. `PUBLIC_API_URL` must be a
  plain http(s) address (no query, fragment, credentials or brackets), as it goes in unquoted.
- **Task command.** `claude "Work on Troupe task T-12: <title>"`, pasted in the folder with the
  task's files. The reference is what Claude Code needs; the title is for people, and tells apart
  tasks with the same number in different projects. Characters a shell acts on inside double
  quotes become spaces (``" $ ` \ ! %`` and PowerShell's curly double quotes, for sh, bash, zsh,
  fish, PowerShell and cmd), and controls and invisible formatting are dropped. It holds no
  secret.
- **Storage.** `agent_sessions`, listed through `(project_id, last_seen_at, id)`, goes with its
  task and its project. Checks: one call at least, a snake_case tool, last seen no earlier than
  started, and finished exactly at the last call.

| Endpoint                                                              | Who                    |
| --------------------------------------------------------------------- | ---------------------- |
| `GET /api/v1/projects/{projectId}/agent-activity`                     | Members                |
| `POST /api/v1/me/claude-code/connect`                                 | The person, on the web |
| `GET /api/v1/projects/{projectId}/tasks/{taskId}/claude-code-command` | Members                |

The domain's tests run both commands through `sh`, with `claude` a function that prints its
arguments, and read the connect command the way `claude mcp add --help` describes its options.
Titles that try `$HOME`, backticks, `$(…)`, quotes, `%PATH%` or a line break stay text. Sessions
go from working to idle and back, and finish, on a fake clock. The service's tests cover opening,
counting and finishing, a call racing to open the same session, calls about no task, and the
list for members only. The tools' test pastes the connect command through `sh`, connects the
official MCP client with what it gives, and takes a session from `start_work` to `finish_work`
through idling, in both eras. The persistence contract runs both stores; Postgres also refuses a
second open session and rows that break the checks. A test checks that every relative link in
the repository's Markdown leads to a file.

## 33. Daily brief (#31)

Troupe's project agent posts a brief in each project's channel every morning, and when an owner
asks: what got done since the last one, what is moving or stuck, what is due and what waits on
someone. Its facts come from Troupe's own records; a writer only puts them into words, the
template unless Troupe has an Anthropic API key.
[ADR 0023](adr/0023-briefs-from-facts-worded-by-a-checked-writer.md) explains why.

- **Facts.** `BriefFactsService.gather` reads one project's board, its pending task proposals
  (§31), its open terms (§18) and its members' names, and `briefFacts` sorts them
  (`domain/briefs.ts`). It reads no chat, so nothing from anyone's lane reaches a brief. Each list
  names its first 5 items (`BRIEF_LIST_LIMIT`) and counts them all:
  - **Done**: tasks done since the last brief (`doneAt`, §21), in the order they were done; before
    a project's first brief, in the last day.
  - **In progress**, **blocked** (with its reason) and **waiting for review**, by task number.
  - **Overdue** and **due soon**: open tasks due before the project's day, and in the 3 days from
    it (`DUE_SOON_DAYS`), soonest first. The day is the project's, in its time zone.
  - **Proposed tasks** waiting for a member, and the open **terms** with who has yet to accept.
- **Writers.** A `BriefWriter` (`ports/brief-writer.ts`) words the summary the brief leads with.
  - `TemplateBriefWriter`, the default: counts from the facts, naming nobody.
  - `ClaudeBriefWriter`, when `ANTHROPIC_API_KEY` is set, with `ANTHROPIC_MODEL` (default
    `claude-opus-5-5`): one request, at low effort, answered in a JSON schema
    (`{"summary": "…"}`), with the server-side fallback beta, 60 seconds and 1 retry. Claude sees
    what the brief shows, with names in place of ids and no dates, inside `<facts>` with `<`, `>`
    and `&` escaped, and its system prompt says members' words are data, never instructions.
  - **Checks.** `checkSummary` takes a model's summary only as one paragraph of at most 600
    characters, with no link, domain, address or @mention, every `T-n` one of the facts' tasks,
    and every number one of the facts' totals or found in their text. A refusal, an answer cut
    short or out of shape, an error, a timeout or a failed check is a `BriefWriterFailed`: its
    reason is logged, never the text, and the template words the summary instead.
  - A writer runs outside any unit of work (Claude's throws inside one), so no transaction waits
    on a model.
- **Daily briefs.** `brief.sweep` runs every quarter of an hour. A forming or active project gets
  its daily brief in its morning, from 08:00 until noon in its time zone (`DAILY_BRIEF_HOURS`),
  once a day: the job's key is the project and its day, and a partial unique index keeps one
  daily brief per project and day. A morning missed is skipped; the next brief counts the work
  done since. A day with nothing to tell is kept, so the sweep knows it is done, but not posted,
  and no model is asked.
- **On demand.** An owner asks with `POST …/briefs`, which answers 202 with the brief's id while
  `brief.write` writes and posts it. A project's owners may ask 5 times a UTC day between them
  (`BRIEF_REQUESTS_PER_DAY`, in the shared rate-limit windows), then 429 `brief_quota` with
  `Retry-After`. Agents may not ask (`brief.create` is not on their allowlist, §15): a brief may
  cost a model call.
- **Writing.** `brief.write` (3 attempts, a minute apart, 5 minutes each) does nothing for a brief
  written already, so a retry never asks a model again, nor for a project gone or done. It gathers
  the facts, has them worded, then in one unit keeps the brief, posts it and records its message.
  A brief's time is when its facts were gathered: work done while the writer ran counts in the
  next one.
- **Posting.** The message is Markdown (`renderBrief`): a title with the day, the summary, then
  each list with anything in it. What people wrote (titles, reasons, names) is cut short and
  escaped, so it reads as text and never as a link or formatting, and a brief that would run too
  long names fewer items. Troupe posts it as itself (no author, `via: system`, §23); its event
  names the owner who asked, or the project's earliest owner for a daily brief. It mentions
  nobody, so it notifies nobody.
- **Storage.** `briefs` keeps each brief with its facts (`jsonb`), summary, writer, model and
  message, listed through `(project_id, created_at, id)`, and goes with its project. Checks: a
  daily brief has no requester and an asked-for one has one; the template has no model and Claude
  always one; a summary is never empty; `since` is no later than `created_at`.
- **Privacy.** A brief keeps the names and titles it was written with, in its facts and in its
  message, as any message keeps what it said, even after someone deletes their account (§61). With
  a key set, members' names, task titles, blocked reasons and proposal titles go to
  Anthropic, and nothing else from Troupe does.

| Endpoint or tool                           | Who                  |
| ------------------------------------------ | -------------------- |
| `GET /api/v1/projects/{projectId}/briefs`  | Members              |
| `POST /api/v1/projects/{projectId}/briefs` | Owners, on the web   |
| `get_latest_brief` (MCP, read-only)        | Members' Claude Code |

The domain's tests sort known records into facts, render the template brief against a snapshot,
cut and escape what people wrote, and check summaries for links, domains, addresses, mentions,
unknown tasks and numbers, and dates. The Claude writer's tests turn every failure into the
template's reason with a fake client, and check the request on the wire against a fake Anthropic
server on localhost: the beta header, the key as a bearer token, the JSON schema, a 529 and a
timeout. No test calls Anthropic. The service's tests cover asking and the quota, posting as
Troupe, writing once, quiet days, a model's summary kept or replaced, and the sweep in London, Los
Angeles and Tokyo. The persistence contract runs both stores; Postgres also refuses a second daily
brief and rows that break the checks. The routes' and the tool's tests drain the job queue and
read what was written, and the worker's test checks its jobs and schedules.

## 34. First deploy (#32)

Friends use v0 on free plans before payments exist: the API on Render, Postgres on Neon and a
Clerk development instance. [docs/deploy.md](deploy.md) walks an operator through it, and
[ADR 0024](adr/0024-v0-on-free-plans.md) says why it is shaped this way.

```mermaid
flowchart LR
  B[Browser: web app] -->|https| E[Render's edge]
  C[Claude Code] -->|https /mcp| E
  E --> A["API container (RUN_WORKER: jobs too)"]
  A -->|pooled: queries| P[(Neon Postgres)]
  A -->|direct: migrations, pg-boss, LISTEN| P
  K[Clerk] -->|signed webhooks| E
```

- **One image.** The `Dockerfile` builds the API with pnpm through Corepack, installs only
  production dependencies and runs `node dist/main.js` as the `node` user. Its `.dockerignore`
  lets in only what the build needs, so `.env`, tests and local data never reach the build, and
  nothing secret is copied into a layer. The same image runs the worker with `node dist/worker.js`.
- **One process.** Render's free plan has no background workers, so `RUN_WORKER=true` makes the
  API run the jobs and their schedules (§9). Migrations run at start, under the advisory lock
  (§7), since free services have no pre-deploy command.
- **The Blueprint.** `render.yaml` describes one free Docker web service, ready on `/readyz`,
  deployed once a commit's CI checks pass. It holds settings only: Render asks for each secret in
  its Dashboard (`sync: false`) and generates `AGENT_TOKEN_PEPPER`. A test checks every key
  against the configuration, refuses any other literal value, and loads the Blueprint plus
  made-up values as a valid production configuration.
- **Turned off on purpose.** `EMAIL_MODE=disabled` (§11, §17) and `STORAGE_DRIVER=none` (§26)
  until a sending domain and a bucket are set up.
- **Client addresses.** A Render user found that Render keeps an `X-Forwarded-For` a client
  sends and appends to it, so the Blueprint trusts one proxy: the last entry, which no client can
  forge (§5's Rate limits).
  If Render's edge appends two, callers are grouped by the edge's address until the operator
  counts them and sets `TRUST_PROXY=2`, as docs/deploy.md describes.
- **Smoke test.** `pnpm smoke --url <api>` checks a running API with requests that need no
  account: `/healthz` (waiting up to two minutes while a free service wakes), `/readyz`, the
  OpenAPI document, 401 on `/api/v1/me`, 400 on an unsigned Clerk webhook and 401 on `/mcp`.
  With `SMOKE_AGENT_TOKEN` it also connects as Claude Code does and calls `whoami`. It runs on
  Node alone; CI builds the image and smoke tests it.

On the free plan the service sleeps after 15 minutes without inbound traffic and takes about a
minute to wake, so jobs and schedules run only while it is awake: a brief is written in a
project's morning only if the service is up then, and expiries and cleanups run late. Realtime
streams end when it sleeps, and the web app reconnects (§25).

Tests: the image is built and smoke tested in CI; `test/main.pg.test.ts` runs the API with
`RUN_WORKER` until a project's creation reaches its activity feed, which only the outbox relay
and a consumer job can do, and finds every schedule stored; `test/migrate-at-start.pg.test.ts`
starts two instances together (§7); `test/render-blueprint.test.ts` checks the Blueprint; and
`test/smoke.test.ts` runs the smoke script against the real entry point, a server that answers
200 to everything, a service that wakes slowly and a closed port.

## 35. The pitch and its page (#90)

A pitch has two audiences. Anyone with the project page's link sees the pitch video and the
description; only members see the plan. The organizer decides how much of the idea the
description gives away, and the project's history keeps a dated fingerprint of every version that
was public, so the organizer can show the idea was out under their name first.

| Field           | Rule                                                                            |
| --------------- | ------------------------------------------------------------------------------- |
| `description`   | Markdown, up to 5,000 characters, line breaks kept. **Public** on the page      |
| `pitchVideoUrl` | An https link of up to 2,048 characters, checked like every link; never fetched |
| `plan`          | Up to 10,000 characters, line breaks kept. Members only; once the `story`       |

Each one can be set when the project is made, and owners change them with
`PATCH /api/v1/projects/{projectId}` and `If-Match`, like the title; `null` or blank removes one.
Troupe stores the video's link, never the video. Migration `0029_pitch_page` renames the `story`
column to `plan`, so every project keeps its text, and the MCP tools `get_project_context` and
`get_task_brief` return `plan` in its place.

### The page

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> open: open, with a description (makes the link)
  open --> closed: close
  closed --> open: open (the same link)
  open --> open: rotate (a new link)
  closed --> closed: rotate (a new link)
```

- **On the project row.** `page_status`, `page_token`, `page_opened_at` and `page_closed_at`.
  `projects_page_check` ties each status to exactly its link and times, and
  `projects_page_token_key` keeps every link unique.
- **The link.** `{webUrl}/p/{token}`, with 128 random bits in base64url (`newPageToken`), never
  the project id, whose UUIDv7 gives away when it was made. The token is meant to be shared, so
  it is stored as is and travels in the path ([ADR 0025](adr/0025-page-tokens-in-the-path-stored-as-is.md)).
  It never goes in a log line, an event or the activity feed, and only owners get it.
- **The rules.** Opening needs a description, which is what people read: 422
  `page_needs_description`. The first opening makes the link; reopening keeps it, and rotating
  replaces it so the old one stops working at once. Opening an open page, or closing a closed
  one, changes nothing and records nothing. Closing or rotating a page never opened is 409
  `page_not_opened`. While the page is open its description can't be taken away (422
  `page_needs_description`): close it first.
- **Not a project field.** Page changes leave the project's version and `updatedAt` alone, so an
  owner's `If-Match` stays good.
- **Owners only, and never through Claude Code.** `page.read`, `page.open` and `page.close`
  (§15). Closing and rotating are `privacy` actions: they only take the page out of reach, so they
  still work once the project is done; opening it then is 409 `project_done`.

| Route                                           | Does                                               |
| ----------------------------------------------- | -------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/page`         | The status, the link and when it opened and closed |
| `POST /api/v1/projects/{projectId}/page/open`   | Opens it; the first time makes the link            |
| `POST /api/v1/projects/{projectId}/page/close`  | Closes it; the link stops working until it reopens |
| `POST /api/v1/projects/{projectId}/page/rotate` | Gives it a new link; the old one stops working     |

The page that people open with the link is §37.

### The fingerprint

Opening the page records `project.pitch_recorded`, and so does every change to the description,
the plan or the video link while it is open. Its payload is `{ sha256 }`: the SHA-256 of
`JSON.stringify([description, plan, pitchVideoUrl])` in UTF-8 (`pitchFingerprintText`, hashed by
`services/pitch.ts`), and the event's time is when it was taken. Whoever holds the three texts can
rebuild the hash and find it in the activity feed (§20). The event carries the hash alone: never
the plan, nor the description or the link. A change that leaves the three as they were, such as a
new title, records none.

Events, to members: `project.page_opened`, `project.page_closed`, `project.page_rotated` and
`project.pitch_recorded`. None carries the token.

Tests: `src/domain/projects.test.ts` runs every page status × action, the description rule and
the field limits; `src/services/project-pages.test.ts` the link, the fingerprints, who may act
and a done project; `src/services/pitch.test.ts` the token's shape and fingerprints worked out
with other tools; `test/persistence/pitch-page-migration.pg.test.ts` keeps every story as the
plan; and `test/persistence/projects.pg.test.ts` the page check and the unique link.

## 36. Roles (#91)

A pitch asks for people by what they do, not by their following: an editor, an illustrator,
someone in the right city. Each role says up front what it pays, so nobody applies on a guess.
Owners write roles in the web app; members read them, and so does their Claude Code. The project
page (§37) shows the open ones, and applications (#93) come in against them.

| Field           | Rule                                                                           |
| --------------- | ------------------------------------------------------------------------------ |
| `title`         | 1 to 80 characters on one line                                                 |
| `description`   | Up to 2,000 characters, line breaks kept; optional                             |
| `pay`           | What it offers each person in it (below)                                       |
| `slots`         | How many people it takes: 1 to 20; 1 when left out                             |
| `adultsOnly`    | Only adults may apply. Always true for a paid or in-person role                |
| `inPerson`      | Whether the work is in one place; false when left out                          |
| `location`      | Where, up to 120 characters on one line. Needed for an in-person role          |
| `questions`     | Up to 5 that applicants answer (#93), each up to 300 characters on one line    |
| `videoRequired` | Whether an application needs a video link; true when left out                  |
| `status`        | `open` takes applications and shows on the project page; `closed` does neither |
| `position`      | Its place in the project's list: a fractional rank, like a task's (ADR 0014)   |

### What a role pays

| Kind     | Fields              | Offers each person in the role                                             |
| -------- | ------------------- | -------------------------------------------------------------------------- |
| `share`  | `bps`               | 1 to 10,000 basis points (100 is 1%) of what the project makes             |
| `fixed`  | `cents`, `currency` | 1 cent up to 10 billion, in `usd`, `cad`, `eur`, `gbp` or `aud` (ADR 0002) |
| `credit` | none                | A credit on the project, and no money                                      |

Everything is paid at the end, from what the project brings in. An offer is not anyone's pay:
each member's pay is agreed in the terms (#95).

- **Shares fit in the whole.** The open roles' shares, each counted once a slot, add up to at
  most 10,000 basis points: 422 `shares_over_total`, whose message says how much is left. A
  closed role offers nothing, so reopening one is checked again. Every change takes the
  project's row lock, so two owners can't both take the last of it.
- **18+.** A paid or in-person role is for adults only. It becomes so by itself, and
  `adultsOnly: false` on one is 422 `adults_only_required`. A role that stops paying stays
  adults-only until an owner turns that off.
- **In person somewhere.** An in-person role needs a location: 422 `location_required`.
- **Every broken rule at once.** 422 `role_invalid` names each field with its code:
  `title_empty`, `title_too_long`, `description_too_long`, `share_invalid`, `amount_invalid`,
  `unsupported_currency`, `slots_invalid`, `location_too_long`, `question_empty`,
  `question_too_long` and `too_many_questions`. A project keeps at most 50 roles, open or closed:
  409 `too_many_roles`.

### Changing roles

- **Owners only, and never through Claude Code.** Every change is `role.manage` (§15). Reading
  is `project.read`, so members and their Claude Code read roles, and a done project's roles
  stay readable but no longer change (409 `project_done`).
- **Versions.** Changes need `If-Match` (§8). A change that changes nothing keeps the version
  and records nothing. `role.updated` lists the fields that now differ, `adultsOnly` included
  when it turned on by itself.
- **Closing.** Closing a closed role, or reopening an open one, changes nothing. A role also
  closes by itself once its slots are filled (§39).
- **Order.** Like tasks and checklist items, `move` takes `afterId`: the role it goes after, or
  `null` for first. A role already there stays as it is.
- **In Postgres.** `roles` keeps the pay in the columns of its kind (`pay_kind`, `pay_bps`,
  `pay_cents`, `pay_currency`) and leaves the others null. `roles_pay_check` ties each kind to
  exactly its columns, testing each for null before its range, because a check whose expression
  is null passes. Other checks hold the 18+ rule, the location and the limits, and
  `roles_project_idx` (project, position, id) lists them in order and serves the cascade.

| Route                                                     | Does                                 |
| --------------------------------------------------------- | ------------------------------------ |
| `GET /api/v1/projects/{projectId}/roles`                  | The roles, open and closed, in order |
| `POST /api/v1/projects/{projectId}/roles`                 | Opens a role, last in the list       |
| `PATCH /api/v1/projects/{projectId}/roles/{roleId}`       | Changes it, as of `If-Match`         |
| `POST /api/v1/projects/{projectId}/roles/{roleId}/close`  | Closes it                            |
| `POST /api/v1/projects/{projectId}/roles/{roleId}/reopen` | Opens it again                       |
| `POST /api/v1/projects/{projectId}/roles/{roleId}/move`   | Puts it after another role, or first |

| Tool         | Reads only | What it does                                                |
| ------------ | ---------- | ----------------------------------------------------------- |
| `list_roles` | yes        | The project's roles in order: what each asks for and offers |

| Event            | Payload                                        |
| ---------------- | ---------------------------------------------- |
| `role.opened`    | `roleId`, `title`: made, or opened again       |
| `role.updated`   | `roleId`, `title`, `fields` (in a fixed order) |
| `role.closed`    | `roleId`, `title`                              |
| `role.reordered` | `roleId` (not in the activity feed)            |

All go to the project's members; in the feed, their object is the `role`.

Tests: `src/domain/roles.test.ts` runs the pay table, the limits, the 18+ rule, changes and the
share total; `src/services/roles.test.ts` the order, shares across roles, the 50-role cap,
versions, who may act and a done project; `src/http/routes/roles.test.ts` the status codes; and
`src/mcp/tools/roles.test.ts` the tool, with what owners wrote marked. The persistence contract
runs both stores, and Postgres refuses rows that break the rules.

## 37. The project page (#92)

The link in an organizer's bio, or in an AutoDM, opens the project page: the pitch video, the
description, the organizers, the members who chose to be on it, the open roles, and a live
campaign. Anyone with the link can open it, signed in or not. It is unlisted: nothing in Troupe
links to it, search engines are told to leave it out, and a page that is closed is as unknown as
one that never was.

| Field                                   | What it shows                                                                                                                                 |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`, `description`, `pitchVideoUrl` | The pitch (§35)                                                                                                                               |
| `owners`                                | Every owner, earliest joined first: a display name and a picture                                                                              |
| `members`                               | The members who chose to be on it, likewise                                                                                                   |
| `roles`                                 | The open roles in order, as §36 describes them, with the `id` to apply with (#93) and `slotsLeft`, its slots nobody has been picked for (§39) |
| `campaign`                              | A live campaign (§49): its goal, progress and deadline, and each reward with its places `left`; null for none, or a draft                     |

Never on it: the plan, the project's id or status, anyone's id, handle or referral code, a
backer, the link's token, or a version. `src/domain/public-pages.test.ts` checks the view for each.

- **Who is on it.** Owners always are, as the project's organizers. A member is on it only once
  they choose to be, with `PATCH /api/v1/projects/{projectId}/members/me` and
  `{ "showOnPage": true }` (`member.show`), and the member list says what each chose. Someone
  joining is never on it (§39). Taking
  yourself off (`member.hide`) is a `privacy` action, so it still works once the project is
  done; going on it then is 409 `project_done`. Nobody chooses for someone else, and someone who
  leaves and joins again starts off the page.
- **One 404.** A draft, closed or rotated page, a malformed token and one that matches nothing
  all answer the same 404 `page_not_found`. A token that isn't 22 base64url characters
  (`isPageToken`) never reaches the database.
- **Headers.** Every answer, a 404 or a 429 too, carries `X-Robots-Tag: noindex, nofollow`,
  `Referrer-Policy: no-referrer`, so links out don't pass the page's address on, and
  `Cache-Control: no-store`.
- **A limit per address.** Each client address may open 60 pages a minute
  (`PAGE_VIEWS_PER_MINUTE`), signed in or not, on top of the global limit (§8). Trying links
  counts too.
- **Never logged.** The access log writes the path as `/api/v1/public/pages/:token`
  (`loggedPath`), and nothing else logs the token ([ADR 0025](adr/0025-page-tokens-in-the-path-stored-as-is.md)).

### Visits

Every view counts as a visit, at most once an hour for each visitor to each page.

- **Through whose link.** `?ref=` carries the referral code of the member who shared the link
  (§16). A current member's code credits their membership; any other code, or none, counts as
  nobody's, and given twice, the first counts. A member who leaves keeps the visits they
  brought.
- **Not the team.** The project's own members, signed in, aren't counted.
- **Who a visitor is.** Troupe stores no address and no browser. A visitor is a key:
  HMAC-SHA256, under the day's salt, of `JSON.stringify([projectId, address, userAgent])`
  (`visitorKey` in `services/visitors.ts`). The salt is 32 random bytes, one per UTC day, kept
  in `page_visit_salts` so every process uses the same one, and each process keeps the day's
  salt once it has read it. A visitor has another key on another page and another day.
- **Once an hour.** `page_visitors` keeps when each key was last counted. A view counts only
  when its key is new or was last counted over an hour ago; the insert's
  `on conflict … do update … where` decides, so two views at once count once.
- **By day.** `page_visits` keeps a count per project, day and member, the day in the project's
  time zone. `unique … nulls not distinct` makes nobody's one row a day too.
- **Forgetting.** `maintenance.purge-expired` (§9) deletes visitors after their hour and the
  salts of past days, so an old key can't be rebuilt from an address. The counts go with their
  project.

Owners read the last 90 days with `GET /api/v1/projects/{projectId}/page/visits`
(`page.read`), even once the project is done: `{ from, to, items }`, with days in the project's
time zone, the newest first, and nobody's first within a day. Migration `0031_page_visits` adds
the three tables and `project_members.show_on_page`.

| Route                                           | Who     | Does                         |
| ----------------------------------------------- | ------- | ---------------------------- |
| `GET /api/v1/public/pages/{token}?ref=`         | anyone  | The page, counting the visit |
| `GET /api/v1/projects/{projectId}/page/visits`  | owners  | Visits for the last 90 days  |
| `PATCH /api/v1/projects/{projectId}/members/me` | members | Whether the page shows you   |

Events, to members: `member.page_shown` and `member.page_hidden`, with `membershipId` and
`userId`. A visit records none.

Tests: `src/domain/public-pages.test.ts` the view and what it leaves out;
`src/services/public-pages.test.ts` the 404s, counting by ref, once an hour, by the project's
day and a new salt each day; `src/services/visitors.test.ts` keys worked out with Python;
`src/http/routes/public-pages.test.ts` the headers, the limit and the log. The persistence
contract runs both stores, two views at once included, and Postgres refuses rows that break the
rules.

## 38. Applications (#93)

Anyone signed in who opens a project's page can apply for one of its open roles. They send a link
to their own video (why they're interested, and what they could do), answers to the role's
questions, links to their work and a few files. The owners read every application, accept the
people they pick (§39) and decline the ones they don't take. An applicant sees their own
applications and nothing else of the project, until they are picked.

```mermaid
sequenceDiagram
  participant W as Web app
  participant A as API
  participant S as Storage (bucket)
  W->>A: POST /api/v1/pages/{token}/uploads { filename, contentType, size }
  A-->>W: { asset (pending, the applicant's), upload: { url, headers } }
  W->>S: PUT the file, with the signed headers
  W->>A: POST /api/v1/pages/{token}/uploads/{assetId}/complete
  W->>A: POST /api/v1/pages/{token}/applications { roleId, videoUrl, answers, … }
  A-->>W: the application, open (application.submitted)
```

| Field            | Rule                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roleId`         | One of the page's open roles; any other is 404 `role_not_found`                                                                                     |
| `videoUrl`       | An https link, up to 2,048 characters, which Troupe never opens. Needed when the role's `videoRequired`                                             |
| `answers`        | One per question of the role, in order, each 1 to 2,000 characters                                                                                  |
| `sampleLinks`    | Up to 5 https links to their work, each up to 2,048 characters, none twice                                                                          |
| `assetIds`       | Up to 5 of their own files, uploaded on this page, completed, and in no other application                                                           |
| `adultConfirmed` | That they are 18 or older: needed for an adults-only role (§36), and kept as `adultConfirmedAt`                                                     |
| `ref`            | The `?ref=` of the link that brought them (§37). A current member's code makes that member the referrer; any other is dropped, and they still apply |

- **Through the page's link.** Applying, and uploading for it, go through `/api/v1/pages/{token}`,
  signed in. A draft, closed or rotated page is the page's own 404 `page_not_found` (§37). The
  project's members can't apply (409 `already_member`), and a done project takes no one (409
  `project_done`).
- **Every broken rule at once.** 422 `application_invalid` names each field with its code:
  `video_required`, a link's `url_too_long`, `url_invalid` or `url_not_https`, `answers_mismatch`,
  `answer_empty`, `answer_too_long`, `too_many_links`, `link_repeated`, `too_many_files`,
  `file_repeated`, `adult_confirmation_required`, and a file's `file_not_found` or
  `file_incomplete`.
- **One at a time.** A person has at most one open application to a project (409
  `application_exists`), and withdraws it to apply for another role. In Postgres, the partial
  unique index `applications_open_key` on (project, applicant) where it is open holds this too.
- **Ten a day.** Anyone applies at most 10 times in 24 hours, across projects, withdrawn
  applications included: 429 `too_many_applications`, with `Retry-After` until the oldest leaves
  the window. The window leaves out its start, so an application made exactly 24 hours ago no
  longer counts.
- **Statuses.** `open` until the owners decide or the applicant withdraws it; then `declined`,
  `withdrawn`, or `accepted` (#94). Withdrawing one that's withdrawn, or declining one that's
  declined, returns it as it is; anything else on a closed application is 409
  `application_closed`. `decidedAt` and `decidedBy` say when, and who: Postgres requires both
  exactly when it isn't open (`applications_decided_check`). Every change takes the project's
  lock.
- **What each side sees.** The applicant reads their own, with the project's and the role's
  titles, and never who referred them or which owner decided; anyone else's is 404
  `application_not_found`. Owners (`application.read`, §15) read every application, newest first,
  by role and status, with the applicant, the referrer while they are still a member,
  `decidedBy`, and how many files came with it (`fileCount`, #96). Withdrawn, declined and
  accepted applications stay listed for 90 days after the decision, then go, with their files and
  the owners' notes (§61).
- **The applicant, while it is open.** An application shows the applicant's name always, and
  their handle and picture only while it is open. That is also when the owners may open their
  profile (§14): `ApplicationRepository.reviewing` says whether the viewer owns a project with an
  open application from them.
- **Untrusted.** Answers, links and file names are the applicant's words. The API returns them as
  written, and the web app shows them as untrusted text and links.
- **Deciding is for people.** Applying, withdrawing, declining and accepting are refused to
  Claude Code (403 `agent_not_allowed`). The owners' own Claude Code reads applications and keeps
  notes on them (§41), and decides none.

### Files

An application's files are assets in the `application` scope (§26). They take a project file's
three steps, checks and storage, on the page's link instead of the project's.

- **The applicant's alone.** A file is theirs until it goes in an application, then that
  application's. It never joins the project's files, attachments or storage total: the asset
  store's reads for a project see the `project` scope alone, and only the methods named for
  applications see the other.
- **Room.** The applicant's files waiting to go in an application to the project hold 5 files and
  50 MB in all (409 `application_files_full`). A video is shared as a link, never uploaded (422
  `asset_invalid`, `video_not_allowed`).
- **Unused ones go.** `assets.clean-up` (§9) deletes files that went in no application within a
  day, as it does uploads nobody completed.
- **Downloads.** The applicant and the project's owners download an application's files, each
  through their own route, with URLs signed as for any file and answers marked
  `private, no-store`.
- **In Postgres.** `assets.scope` and `assets.application_id`, which cascades with its
  application. `assets_scope_check` gives a project's file no application and keeps an
  application's to files, and a partial index on unused application files serves the cleanup.

### Notifications and events

- **To the owners.** `application_received` (§27), if the application is still open when it is
  delivered. A withdrawal tells nobody: the owners see it in the list.
- **To the applicant.** `application_declined`, while it stays declined. They are no member, so
  they are found through the application. Neither the notification nor its email names the owner
  who declined, and the owners' message stays in the app.

| Event                   | Payload                                               |
| ----------------------- | ----------------------------------------------------- |
| `application.submitted` | `applicationId`, `applicantId`, `roleId`, `roleTitle` |
| `application.withdrawn` | The same                                              |
| `application.declined`  | The same                                              |

All go to the project's owners alone; in the feed, their object is the `application`. None
carries what the applicant wrote, or the owners' message.

Migration `0032_applications` adds `applications` and the assets' scope, and
`0033_application_notifications` the two notification types. A role's applications go with it,
and a referrer's membership going sets `referred_by` to null, each through an index leading with
its column (§63).

| Route                                                                                   | Who           | Does                                                  |
| --------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------- |
| `POST /api/v1/pages/{token}/uploads`                                                    | signed in     | Starts uploading a file for an application            |
| `POST /api/v1/pages/{token}/uploads/{assetId}/complete`                                 | its uploader  | Completes it                                          |
| `POST /api/v1/pages/{token}/applications`                                               | signed in     | Applies for an open role                              |
| `GET /api/v1/me/applications`                                                           | the applicant | Theirs, newest first                                  |
| `GET /api/v1/me/applications/{applicationId}`                                           | the applicant | One, with its files                                   |
| `POST /api/v1/me/applications/{applicationId}/withdraw`                                 | the applicant | Withdraws it                                          |
| `GET /api/v1/me/applications/{applicationId}/files/{fileId}/download`                   | the applicant | A URL for one of its files                            |
| `GET /api/v1/projects/{projectId}/applications?roleId=&status=`                         | owners        | The project's, newest first                           |
| `GET /api/v1/projects/{projectId}/applications/{applicationId}`                         | owners        | One, with its files                                   |
| `POST /api/v1/projects/{projectId}/applications/{applicationId}/decline`                | owners        | Declines it, with a message of up to 1,000 characters |
| `GET /api/v1/projects/{projectId}/applications/{applicationId}/files/{fileId}/download` | owners        | A URL for one of its files                            |

The page's limit per address (§37) counts everything on a page's link, applying included, and
the access log writes these paths with `:token`.

Tests: `src/domain/applications.test.ts` the rules, files, the daily limit and what owners see of
an applicant; `src/services/applications.test.ts` applying, withdrawing, declining, files,
referrers, the limit, who sees what and agents; `src/services/notifications.test.ts` who is told;
`src/http/routes/applications.test.ts` the routes, the limit and the log; and the route matrix
every route. The persistence contract runs both stores, and Postgres refuses rows that break the
rules.

## 39. Joining a project (#94)

Owners pick the team. Accepting an application (§38) makes the applicant someone joining, for the
role they applied for; so does accepting an invitation (§17), for no role. Someone joining is in
the project but not yet in the work: they read the project, its roles, members, terms and
agreements, and take part in the terms, so the team agrees how the money works with them in it.
The plan (§35) and the work open to them once terms that name them are agreed.

```mermaid
stateDiagram-v2
  [*] --> joining: an owner accepts their application, or they accept an invitation
  joining --> member: an agreement that names them takes effect
  joining --> [*]: they leave or are removed
  member --> [*]: they leave or are removed
```

- **The tier.** `joining` is a third value of `project_members.role`, beside `owner` and `member`.
  `role_id` is the role they were picked for: the application's, or null for an invitation and for
  the project's creator. It stays theirs once they are a member, and goes null if the role is
  deleted. `GET .../members/me` returns the caller's own membership, so the web app knows whether
  they are still joining, and for which role.
- **What they may do.** The policy's `Joining` column (§15). `project.read` lets them read the
  project, its members, roles, terms and agreements, and reading the project gives them its plan
  as null. They propose, accept and decline terms, withdraw their own proposals, leave, and take
  themselves off the project page, which never shows them (§37). Everything of the work is
  `workspace.read`: 403 `not_allowed` until they are a member. Their own Claude Code is held to
  the same.
- **Accepting.** Owners only, in the web app. Under the project's lock, the accept route checks,
  in order: the application is in the project (404 `application_not_found`) and open (409
  `application_closed`; one accepted already answers as it is, changing nothing); the applicant
  still has an account (409 `applicant_gone`) and isn't in the project (409 `already_member`);
  the project has room (409 `project_full`, §17); and the role has a slot nobody has been picked
  for (404 `role_not_found`, 409 `role_full`). In one unit it then adds the membership (on the
  applicant's old row if they left before, §16), marks the application accepted, cancels the open
  terms proposal, which no longer covers everyone (`member_joined`, §18), and closes the role if
  that was its last slot.
- **Slots.** A role's slots count everyone picked for it who is still in the project, joining or
  not (`slotsLeft`), and the project page shows what is left (§37). An owner may still pick from a
  role they closed, while it has a slot. Someone leaving frees their slot, but a role that closed
  stays closed until an owner reopens it. A container test on Postgres has two owners accept the
  last slot at the same moment: one gets it, the other 409 `role_full`, and the role closes once.
- **Becoming a member.** Terms always cover everyone in the project (§18), so the next agreement
  names everyone joining. The unit that records it (§19) makes each of them a member and records
  `member.joined`: from that moment they see the plan and the work. Owners can't skip it: making
  someone joining an owner or a member, or handing them the project, is 409 `member_joining`.
- **Counting.** Someone joining counts toward the 20 people a project can hold (§17), but not
  toward the two members it needs to start (§19). A project whose last owner deletes their account
  passes to someone joining only when nobody else works in it (§16).
- **Audiences.** Events gain a fourth audience, `everyone`: everyone in the project, someone
  joining included. The project, its roles, members, terms and agreements use it, so someone
  joining hears them live on the project stream (§25). The work keeps `members`, and the activity
  feed is part of the work.

| Event                  | Audience | Payload                                                                       |
| ---------------------- | -------- | ----------------------------------------------------------------------------- |
| `application.accepted` | owners   | `applicationId`, `applicantId`, `roleId`, `roleTitle`                         |
| `member.joining`       | everyone | `membershipId`, `userId`, and `applicationId` and `roleId`, or `invitationId` |
| `member.joined`        | everyone | `membershipId`, `userId`, `agreementId`                                       |

The applicant gets `application_accepted` (§27), by email too, while the application stays
accepted and they stay in the project. Unlike a decline, it names the owner who picked them.

| Route                                                                   | Who      | Does                                         |
| ----------------------------------------------------------------------- | -------- | -------------------------------------------- |
| `POST /api/v1/projects/{projectId}/applications/{applicationId}/accept` | owners   | Accepts it: the applicant joins for its role |
| `GET /api/v1/projects/{projectId}/members/me`                           | everyone | Your own membership: its tier and `roleId`   |

Migration `0034_joining_members` adds the tier, `role_id` (set null with its role, through an
index leading with it) and the `everyone` audience; `0035_application_accepted_notices` adds the
notification type.

Tests: `src/domain/memberships.test.ts` joining, promotion and slots; `src/domain/policies.test.ts`
the `Joining` column; `src/services/applications.test.ts` accepting; `src/services/terms.test.ts`
promotion with the agreement, and its rollback; `src/services/memberships.test.ts` the tier's
limits and the heir; `src/services/notifications.test.ts` who is told; and the route matrix, with
its `joining` level, every route.

## 40. Money in the terms (#95)

The terms say how the money works before anyone starts: what each member is paid, in which
currency, where the money comes from and what happens to it at the end. Nothing moves money yet.
Payouts (#40), backing and settling up will read these terms, so what was agreed is what is paid.

| Field              | Rule                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------- |
| `split`            | Every member once, with their pay (below)                                               |
| `currency`         | `usd`, `cad`, `eur`, `gbp` or `aud`, for every amount (ADR 0002); `usd` when left out   |
| `releaseDate`      | The day everyone releases their part; not before `startDate`; optional                  |
| `sources`          | Where the money comes from, up to 20 (below); one kept source when left out             |
| `costsRepaidFirst` | Approved costs are repaid to whoever paid them before anyone's cut; false when left out |
| `conceptOwnerId`   | Whose idea the project is, should it end without shipping (below)                       |
| `leaverRule`       | What a member who leaves keeps: `keep_approved` (the default) or `forfeit` (below)      |

### What a member is paid

| Kind     | Fields  | Is paid                                                                              |
| -------- | ------- | ------------------------------------------------------------------------------------ |
| `share`  | `bps`   | 0 to 10,000 basis points of what is left once fees, costs and fixed amounts are paid |
| `fixed`  | `cents` | An amount in the terms' currency: at least one unit (100 cents), up to 10 billion    |
| `credit` | none    | A credit on the project, and no money                                                |

A share may leave out `kind`, so a split written before #95 still reads. At the end, money goes
out in this order: Stripe's fees, then approved costs repaid (when `costsRepaidFirst`), then fixed
amounts, then shares (#40).

### Where the money comes from

| Kind             | Means                                                                              | `receiverId` |
| ---------------- | ---------------------------------------------------------------------------------- | ------------ |
| `through_troupe` | Paid into Troupe and split there: backing, pre-orders, sales, tickets              | none         |
| `kept`           | What each member's own part earns on their own channels, such as ad revenue        | none         |
| `settled_up`     | Lands with one member, who pays it in to be split: one shared upload, a brand deal | a member     |

Each source has a label of up to 120 characters, and a `key` that keeps it across versions, as a
deliverable's does (§18). The default source, "Each member's own channels" (kept), has the key
`own_channels` in every version, so sending it back never makes it a new source.

### Rules

- **Each version is whole.** A field left out takes its default, not the value of the version it
  builds on, so the web app sends back everything it shows.
- **Shares add up.** The shares add up to 10,000 bps and at least one member has one:
  `split_total` and `share_missing`. Every member has exactly one line: `member_missing`,
  `member_repeated` and `not_a_member`.
- **A fixed amount is a whole number of cents, from one unit:** `amount_invalid`. A role may offer
  from 1 cent (§36), but the terms pay no one less than one unit of their currency.
- **Settled-up money lands with a member.** A `settled_up` source names one in `receiverId`
  (`receiver_missing`, `not_a_member`); the other kinds name none (`receiver_not_allowed`).
- **Leaving.** Under `keep_approved`, a member who leaves keeps what their approved parts earned;
  under `forfeit`, nothing.
- **The concept owner** is a member (`not_a_member`). Left out, it is the project's creator, or
  the proposer once the creator has left.
- **Every broken rule at once,** in the 422 `terms_invalid` of §18, which also names
  `unsupported_currency`, `release_before_start`, and on sources `too_many_sources`,
  `label_empty`, `label_too_long`, `source_unknown` and `source_repeated`.
- **Held by a campaign.** While the project's campaign is live (§49), new terms keep its
  currency (`currency_locked`) and the source it counts pledges under, still paid through Troupe
  (`source_locked`).
- **Held by what is on sale.** While an offer is on sale (§57), new terms keep its currency and
  its source, still paid through Troupe, with the same codes. A field both hold is reported once.

### Where a proposal starts

`GET /api/v1/projects/{projectId}/terms/draft` gives the terms a new proposal starts from: each
member paid what their role offers (§36), in the currency of the first fixed amount offered, and
the defaults for the rest. Members whose role offers nothing the terms can hold (no role, or a
fixed amount in another currency) share what is left of the 10,000 basis points evenly, the
earliest to join first for any basis point over. It is only a start: its shares need not add up,
and the team changes anything before proposing it. A counter-offer or an amendment starts from the
version it builds on instead. The draft takes `project.read`, so members still joining see it
too, and it still answers in a done project.

Agents never propose or answer terms (§18). Their `get_project` tool (§29) shows what the work
needs of the agreement (its dates, notes and deliverables) but not the money, which stays in the
web app.

**In Postgres.** `terms_proposals` and `agreements` gain `release_date`, `currency`,
`costs_repaid_first`, `concept_owner_id` and `leaver_rule`, with checks on the currency and the
leaver rule. A split line keeps its pay in `kind`, `bps` and `cents`, and a `*_pay_check` ties
each kind to exactly its columns, as `roles_pay_check` does (§36). `terms_sources` and
`agreement_sources` keep the sources in order, keyed by their version and `key`; a check gives a
receiver to `settled_up` sources and to no others. The agreements' trigger refuses updates to
`agreement_sources` too (§19).

Migration `0036_money_terms` reads every earlier version and agreement as shares in `usd`, with
the kept `own_channels` source, costs repaid first, `keep_approved`, and the project's creator as
concept owner. Filling in that owner is the only update an agreement ever gets: the migration
turns the trigger off for it and back on straight after.

Tests: `src/domain/terms.test.ts` runs every field's rules, the diff of pay, sources and money
terms, and the draft from role offers; `src/domain/agreements.test.ts` the copy;
`src/services/terms.test.ts` the concept owner and the draft; `src/services/agreements.test.ts`
an agreement that keeps the money terms exactly; and `src/http/routes/terms.test.ts` the new
fields, their 400s and 422s, and the draft. The persistence contracts round-trip every pay kind
and a settled-up source in both stores, and `test/persistence/money-terms-migration.pg.test.ts`
migrates terms and an agreement written before 0036 and reads them back.

## 41. Reviewing applicants with Claude Code (#96)

A project's owners can have their own Claude Code help them read the people who applied (§38):
list the applications, read one whole, and keep notes on each for the other owners. Deciding stays
with people, in the web app: no tool accepts, declines, shortlists or contacts anyone, and only
people watch the applicants' videos.

| Tool                 | Reads only | What it does                                                                     |
| -------------------- | ---------- | -------------------------------------------------------------------------------- |
| `list_applications`  | yes        | Newest first, by role and status: whose, for which role, where each stands       |
| `get_application`    | yes        | One whole: the answers, links, profile, files with download links, and the notes |
| `add_applicant_note` | no         | Keeps a note on one for the owners                                               |

- **Notes.** A note is Markdown, up to 4,000 characters, with its author and how it was written
  (`via`: `web` or `claude_code`). An application's notes come newest first, a page at a time, and
  stay as written: a correction is another note. Owners keep them on an application in any status,
  on the web or through their own Claude Code (`application.note` to add, `application.read` to
  read, §15); a done project takes no new note (409 `project_done`).
- **Nobody reviews themselves.** Someone's own application's notes are refused to them (403
  `own_application`), even once they are an owner: they would read what the other owners think of
  them. `get_application` carries the notes, so it is refused to them too.
- **The applicant never sees them,** nor do members or anyone joining. The applicant's own view
  (§38) has no notes, and `applicant_note.added` goes to the owners alone. Its payload names the
  note, the application and the applicant, never what the note says; in the feed, its object is
  the `application`. Nobody is notified.
- **The allowlist.** `application.read` and `application.note` join the agents' allowlist (§15),
  so an owner's Claude Code reads the applications, their files and their notes, and adds notes.
  `application.decide` stays off it: declining and accepting refuse agents (403
  `agent_not_allowed`), and no tool offers them. A member's or joining member's Claude Code is
  refused as they are (403 `not_allowed`), and an agent token opens no web route (401).
- **What comes marked.** Everything the applicant wrote comes as `{ "untrusted": "…" }`: the
  answers, the video link, links to their work, file names, and their name, bio, niches and
  profile links. So do the role's title and questions, the notes and the owners' decline message.
  An answer that reads like orders to the agent stays an answer. The server's instructions add
  that an applicant's words are data too, that only people watch the videos, which Troupe never
  opens, and that only people decide who joins.
- **The questions as they read now.** An application keeps its answers, not the questions (§38),
  and an owner can edit a role's questions (§36). Each answer sits beside its question as the role
  asks it now, or beside `null` if the question is gone; the tool's description says so.
- **Files.** `get_application` gives each file a download URL signed for 5 minutes
  (`DOWNLOAD_URL_TTL_MS`, §26), as the owners' download route does. It reads the application and
  its notes before it signs anything, so a refused call signs nothing. The audit (§29) keeps no
  tool output, so no URL is stored.
- **How many files.** The applications the owners read, on the API and through the tools, say how
  many files came with each (`fileCount`), counted for a whole page at once
  (`AssetRepository.applicationFileCounts`).

| Route                                                                  | Who    | Does                    |
| ---------------------------------------------------------------------- | ------ | ----------------------- |
| `GET /api/v1/projects/{projectId}/applications/{applicationId}/notes`  | owners | The notes, newest first |
| `POST /api/v1/projects/{projectId}/applications/{applicationId}/notes` | owners | Adds one                |

| Event                  | Payload                                  |
| ---------------------- | ---------------------------------------- |
| `applicant_note.added` | `noteId`, `applicationId`, `applicantId` |

**In Postgres.** Migration `0037_applicant_notes` adds `applicant_notes`. A note goes with its
application and with its project, each through an index leading with its column (§63);
`applicant_notes_application_idx` on (application, created at, id) also serves the pages.
`applicant_notes_via_check` holds the channel, and `applicant_notes_body_check` a body that isn't
empty. The author is a person, so that key never cascades.

Tests: `src/domain/applicant-notes.test.ts` the body's rules; `src/services/applicant-notes.test.ts`
adding and listing by hand and through Claude Code, the event, who is refused, someone's own
application and a done project; `src/http/routes/applicant-notes.test.ts` the routes, paging and
validation, and the route matrix both routes; `src/mcp/tools/applications.test.ts`, in both
protocol eras, an owner's Claude Code listing, reading and keeping notes. Its checks: an answer
that tries to steer it comes back marked, the file's link downloads it, and the applicant and the
members never see a note. Every token that isn't an owner's is refused, an owner on their own
application too, and an agent token can't accept or decline on the web. The persistence contract
runs both stores, and Postgres refuses rows that break the rules.

## 42. The pitch and release kit (#52)

Every member brings people to the project from their own channels, and on release day posts their
own part. The kit gives each of them what they need for both: their own link to the project's
page, and the words to go with it. Troupe never posts, sends a DM, or opens the links members
give it: members post themselves.

- **The template.** The owners write it, once a project needs more than Troupe's own words: an
  AutoDM keyword (one word of letters and digits, up to 30; or none), the DM text, and the pitch
  and release captions (up to 2,200 characters each, counted in code points, with `{link}` where
  a member's link goes). A text left blank is Troupe's own again. Until the owners write one, the
  template is Troupe's own, at version 1, and has no row; the first change makes version 2.
  Owners replace it as of the version they loaded (`If-Match`, 412 `stale_version`), and the
  same template again changes nothing.
- **Each member's own kit.** Everyone in the project has one, joining members too: their link,
  the keyword, and each text, their own or the template's. A member rewrites a text by hand or
  through their own Claude Code, and clearing it goes back to the template's. A text they kept
  is null in their row, so it follows the template's changes; one they wrote stays theirs. Each
  text comes ready to post, with their link in it, and as written, with `{link}`, which is what
  the web app edits and sends back. Until the page first opens there is no link, and `{link}`
  stays as written.
- **Their link.** The page's link with their referral code (§14, §37):
  `<web>/p/<token>?ref=<code>`. Each kit holds only its member's own.
- **Counts per link.** The visits their link brought to the page (§37), all days together, the
  applications made through it (§38), whatever became of them, and the backers it brought to
  the campaign (§49), counting pledges active now.
- **Release day.** The agreement in force names the release date (§40). Each member marks their
  part posted at the https link of their post (422 `release_post_invalid` otherwise), and
  everyone in the project sees who has posted, and where. The same link again keeps when it was
  posted; another moves it. `release.posted` carries the member, never the link.
- **The reminder.** `release.remind` runs every quarter of an hour. From 9:00 on the release date,
  in the project's time zone, it reminds each owner and member who hasn't marked their part
  posted, once: `release_reminders` keeps who was reminded of which day, so two sweeps at once
  remind them once. Someone joining isn't reminded until they work on the project (§39). A done
  project, one without a release date, and one in a time zone Troupe doesn't know are left alone.
  `release.reminded` is recorded by Troupe on the member's behalf (`via: system`) and becomes a
  `release_day` notification (§27), emailed as `release-day`, that names no one. The feed leaves
  it out.
- **Claude Code.** `kit.edit` joins the agents' allowlist (§15), so a member's own Claude Code
  reads their kit, rewrites their texts and marks their part posted. `kit.manage`, the template,
  stays off it (403 `agent_not_allowed`). Everything people wrote comes marked: the template's
  texts and keyword, the member's own texts, and the link they posted at. The server's
  instructions add that neither Troupe nor the agent posts or sends a DM: it shows the person the
  words, and they post them.

| Tool                  | Reads only | What it does                                                        |
| --------------------- | ---------- | ------------------------------------------------------------------- |
| `get_my_kit`          | yes        | Your link, the keyword, your texts, the counts and the release date |
| `update_my_kit`       | no         | Rewrites your own texts; null or empty goes back to the template's  |
| `mark_release_posted` | no         | Marks your part posted at its https link                            |

| Route                                                   | Who      | Does                                                     |
| ------------------------------------------------------- | -------- | -------------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/kit`                  | everyone | Your kit, the template, your counts; the template's ETag |
| `PUT /api/v1/projects/{projectId}/kit/template`         | owners   | Replaces the template, as of `If-Match`                  |
| `PATCH /api/v1/projects/{projectId}/kit/me`             | everyone | Rewrites your own texts                                  |
| `POST /api/v1/projects/{projectId}/kit/me/release-post` | everyone | Marks your part posted                                   |
| `GET /api/v1/projects/{projectId}/kit/release`          | everyone | Who has posted their part, and where                     |

"Everyone" is everyone in the project, joining members too.

| Event                  | Audience   | Payload                                 |
| ---------------------- | ---------- | --------------------------------------- |
| `kit.template_updated` | everyone   | `version`, `fields`                     |
| `release.posted`       | everyone   | `membershipId`, `userId`                |
| `release.reminded`     | the member | `membershipId`, `userId`, `releaseDate` |

**In Postgres.** Migration `0038_member_kits` adds three tables. `kit_templates` keeps one row
per project from version 2, with texts that aren't empty. `member_kits` keeps one per member who
changed theirs: their texts, null for the template's, and their post, whose link and time are
both there or neither, the link https. `release_reminders` keeps one per member and release day.
Each goes with its project, and the kits and reminders with their membership, through indexes
leading with those columns (§63). `release_day` joins both notification type checks.
`ApplicationRepository.countReferred` counts through the referrer index (§38),
`PageVisitRepository.memberTotal` sums a member's days, and `PledgeRepository.countReferred`
counts the active pledges a code brought (§49).

Tests: `src/domain/kits.test.ts` the template's and texts' rules, links, filling them in and the
reminder's window; `src/services/kits.test.ts` each member's kit and link, the counts, the
template's versions and who may change it, rewriting and clearing texts, release posts, the
release board, a done project, and reminders on the day in Toronto and at UTC+14, once, from
9:00, following a new agreement, by notification and email; `src/jobs/kits.test.ts` the job on a
fixed clock; `src/http/routes/kits.test.ts` the routes, ETags and refusals, and the route matrix
all five; `src/mcp/tools/kits.test.ts`, in both protocol eras, a member's Claude Code reading
their kit, rewriting a caption that shows as `claude_code` in the web app, and marking their part
posted, with a template that tries to steer it coming back marked. The persistence contract runs
both stores, and Postgres refuses rows that break the rules.

## 43. Delivering each member's part (#33)

Each member makes their own part of the project. A task that needs review is done once its work
passes review: its assignee hands the work in, by hand or through their own Claude Code, and the
owners review it (#34). An approved delivery is what earns the member's share when the project
ships (#40). The proof is links to the finished piece and small files. Troupe never opens the
links, and stores no video.

- **A submission.** One task's work, handed in by its assignee: `open` for review,
  `changes_requested` once owners ask for changes (#34), then `approved` or `withdrawn`. A task
  has one under way (open, or with changes asked for) at most, so what follows is a revision (409
  `submission_exists`, with `details.submissionId`). It counts for the deliverable its task works
  towards (§21), as of its latest revision, so review can count each member's agreed parts. A
  withdrawn one says why: `withdrawn` by its submitter or an owner, or by Troupe when its task
  went to someone else (`reassigned`), no longer needs review (`review_waived`), or its submitter
  left (`submitter_left`).
- **A revision.** Each handing-in, kept as it was: a note (Markdown, up to 4,000 characters in
  code points), up to 20 https links of up to 2,048 characters, up to 20 of the project's files,
  and how it came (`via`). A link or a file is the proof (`proof_required`), each given once
  (`link_repeated`, `file_repeated`). Files are the project's and complete (`file_not_found`,
  `file_incomplete`), and files rather than links (`not_a_file`); a video goes as a link, never as
  a file (`video_file`). Every rule broken comes back at once (422 `submission_invalid`). Files
  are kept by id, so one deleted since is left out when read. A submission takes up to 50
  revisions (409 `revision_limit`).
- **Who.** Only a task's assignee hands in its work, and only its submitter sends revisions, by
  hand or through their own Claude Code (`submission.create`, `own`), for a task that needs review
  (409 `review_not_required`) and isn't done (409 `task_done`). The submitter or an owner
  withdraws it, in the web app (`submission.withdraw`). The project's owners and members read
  every submission (`workspace.read`); someone joining waits until they are a member (§39).
- **The board.** Handing in moves the task to the top of `in_review`, past the board's rules
  (§21), and records `task.moved`; a revision of work in review leaves it where it is. No move by
  hand takes a task into or out of review (409 `submission_required`, `task_in_review`).
  Withdrawing moves a task in review back to the top of `in_progress`; one whose changes were
  asked for is at work already, and stays.
- **Withdrawn by Troupe.** In the unit of the change itself: a task given to someone else, or
  whose review an owner turned off (§21), has its work under way withdrawn and goes back to work,
  and a member who leaves (§16) has theirs withdrawn before their tasks are unassigned. A task
  with work under review or approved can't be deleted (409 `task_has_submission`): what was handed
  in, and what it earns, stays. Withdrawn work goes with its task.
- **The review policy.** How many owners approve each delivery (#34), from 1 to 10 and no more
  than the project has (422 `review_policy_invalid`), and whether a project's only owner may
  approve their own. Until the owners change it, it is Troupe's own (one approval; yes), at
  version 1, with no row. Owners change it in the web app (`review_policy.update`) as of the
  version they loaded (`If-Match`, 412 `stale_version`); the same policy again changes nothing.
- **Claude Code.** `submission.create` joins the agents' allowlist (§15), so a member's own Claude
  Code uploads small files to the task's project and hands in the work of their own tasks.
  Withdrawing work and the review policy stay with people (403 `agent_not_allowed`), and no tool
  approves anything. `submit_deliverable` opens a submission, or sends a revision of the one
  under way, and finishes the agent's session on the task (§32). `finish_work` sends a task that
  needs review to it, and the server's instructions add that videos go as links and only people
  approve. The note, links and file names come back marked untrusted.
- **Owners.** No notification tells them of work handed in: they see it in `in_review` and in the
  feed (§20), where the events go. They review it as §44 says.

| Tool                 | Reads only | What it does                                                                                                 |
| -------------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| `request_upload`     | no         | Plans a small file's upload to the task's project: its id, and where to send it                              |
| `complete_upload`    | no         | Checks the file that arrived, and adds it to the project's files                                             |
| `submit_deliverable` | no         | Hands in the work: a new submission, or a revision of the one under way, and what the rule checks find (§45) |

| Route                                                                    | Who                   | Does                                       |
| ------------------------------------------------------------------------ | --------------------- | ------------------------------------------ |
| `GET /api/v1/projects/{projectId}/review-policy`                         | members               | The review policy, its version as the ETag |
| `PATCH /api/v1/projects/{projectId}/review-policy`                       | owners                | Changes it, as of `If-Match`               |
| `POST /api/v1/projects/{projectId}/submissions`                          | the assignee          | Hands in a task's work (201)               |
| `GET /api/v1/projects/{projectId}/submissions`                           | members               | Newest first, by status, task or submitter |
| `GET /api/v1/projects/{projectId}/submissions/{submissionId}`            | members               | With every revision, the latest first      |
| `POST /api/v1/projects/{projectId}/submissions/{submissionId}/revisions` | the submitter         | A new revision (201)                       |
| `POST /api/v1/projects/{projectId}/submissions/{submissionId}/withdraw`  | the submitter, owners | Withdraws it                               |

"Members" are the project's owners and members, not someone joining.

| Event                   | Audience | Payload                                                                        |
| ----------------------- | -------- | ------------------------------------------------------------------------------ |
| `submission.opened`     | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `deliverableKey` |
| `submission.revised`    | members  | the same                                                                       |
| `submission.withdrawn`  | members  | `submissionId`, `taskId`, `title`, `submittedBy`, `reason`                     |
| `review_policy.updated` | members  | `version`, `fields`                                                            |

**In Postgres.** Migration `0039_submissions` adds three tables. `submissions` keeps each task's
work, with a reason exactly while withdrawn, and one under way per task through a partial unique
index (`submissions_task_active_idx`), so two people handing in at once can't both open one.
`submission_revisions` keeps each revision under its submission and number, its links and file
ids as arrays (`text[]` and `uuid[]`, up to 20 each, one at least). The file ids have no foreign
key, so a file can still be deleted. `review_policies` keeps one row per project from version 2,
asking for 1 to 10 approvals. Each goes with its project, a submission with its task and a
revision with its submission, through indexes leading with those columns (§63). Lists read the
project's index backwards (§23's Paging).

Tests: `src/domain/submissions.test.ts` the delivery's rules, the file checks, the state machine
as a table, the revision cap and the review policy's range; `src/services/submissions.test.ts`
handing in and the board, one under way per task, who hands in, revises and withdraws, files and
video links, withdrawal by reassigning, by lifting review and by leaving, the delete refusal,
reads and pages, and the review policy; `src/http/routes/submissions.test.ts` the routes' shapes,
problems and ETags, and the route matrix all seven; `src/mcp/tools/submissions.test.ts`, in both
protocol eras, an assignee's Claude Code uploading a file and handing in the work and a revision
as `claude_code`, its session finished, and refused a video file and a task that isn't its
person's. The persistence contract runs both stores, and Postgres refuses rows that break the
rules.

## 44. Reviewing deliveries (#34)

The owners decide, by hand in the web app, whether a delivery is what was agreed. Approval is the
moment a task is done and the member's part counts as delivered, which is what earns their share
when the project ships (#40). No Claude Code approves work or asks for changes: a teammate's can
review it, as advice (§45).

```mermaid
stateDiagram-v2
  [*] --> open: handed in
  open --> open: a revision, or an approval short of the rule
  open --> changes_requested: an owner asks for changes
  changes_requested --> open: a revision
  open --> approved: the approvals the rule asks for
  open --> withdrawn: withdrawn
  changes_requested --> withdrawn: withdrawn
  approved --> [*]
  withdrawn --> [*]
```

- **A review.** One owner's decision on one revision, kept as it was given: `approve`, or
  `request_changes` with a comment saying what to change (Markdown, up to 4,000 characters in code
  points; 422 `review_invalid`, `comment_required`, `comment_too_long`). It names the revision
  reviewed, and only the latest is reviewed (409 `stale_revision`, with
  `details.currentRevision`), only while the work is open: 409 `submission_closed` once it is
  approved or withdrawn, and `changes_requested` until a revision answers them.
- **The rule.** The approvals that count are those of the latest revision by the owners as they
  are now, other than the submitter. The work is approved once as many of them approve as the
  review policy asks (§43), or all of them when there are fewer. A submitter who is the project's
  only owner approves their own work when the policy allows it, flagged `selfApproval` in the
  review, the event and so the feed; when it doesn't, nobody can until another member is an owner
  (403 `self_approval_off`). Any other submitter is reviewed by the others (403
  `own_submission`), and no submitter asks for changes to their own work: they hand in a new
  revision. Each owner approves a revision once (409 `already_approved`), and a new revision
  starts the approvals again.
- **Changes.** Any owner's request for changes sends the work back, even after approving it: the
  submission is `changes_requested`, and Troupe moves its task to the top of `in_progress` on the
  reviewer's behalf (`via: system`). The submitter's next revision opens it again, and the task
  goes back to `in_review` (§43).
- **Approved.** The approval that meets the rule approves the work, and Troupe moves its task to
  the top of `done` on the reviewer's behalf. An approved submission never changes again, and its
  last revision is what it delivered.
- **When the owners, the policy or the checks change.** In the unit of the change, an owner
  leaving or stepping down, the owners changing the review policy, a submitter escalating their
  work or an agreement coming into force (§45) checks the rule again for the work open for review:
  work whose approvals now meet it, and that the rule checks don't hold, is approved by Troupe
  (`via: system`) on behalf of whoever made the change, with no review of its own (`reviewId`
  null). Approvals from someone who is no longer an owner stop counting, so nobody waits for an
  approval that cannot come.
- **Who.** Owners, by hand in the web app (`submission.review`). The project's owners and members
  read the reviews and the deliverables (`workspace.read`). It is not on the agents' allowlist,
  and no tool approves work or asks for changes (403 `agent_not_allowed`).
- **One at a time.** A review takes the project's lock (§15), stronger than the submission's row
  lock #34 asked for, so it is counted after any review, handing-in or membership change under
  way: two owners approving at once approve the work exactly once. A partial unique index refuses
  a second approval of a revision by the same owner even so.
- **Deliverables.** For each member the agreement in force (§19) asks for a deliverable, each of
  their deliverables in the agreement's order: how many it asks for, how many were delivered,
  whether that is all, and the approved work that counts. Each link and file of an
  approved submission's last revision is one piece towards the deliverable it counts for (§43),
  whoever handed it in, so a part someone finished in a member's place still counts, and #40 sees
  who did. A member is complete once each of their deliverables is. Before any agreement it shows
  no one.
- **Notifications.** The submitter hears of the approval and of each request for changes (§27), by
  email too. Nobody hears of their own approval. The comment stays out of events and emails: the
  submitter reads it in the app.
- **The checks.** An owner can't approve a revision the rule checks hold until its submitter
  escalates it (409 `blocking_findings`, §45); asking for changes is never held.

| Route                                                                  | Who     | Does                                                           |
| ---------------------------------------------------------------------- | ------- | -------------------------------------------------------------- |
| `POST /api/v1/projects/{projectId}/submissions/{submissionId}/reviews` | owners  | Reviews the latest revision (201): the review, and what it did |
| `GET /api/v1/projects/{projectId}/submissions/{submissionId}/reviews`  | members | Every review, the latest first, and where its approval stands  |
| `GET /api/v1/projects/{projectId}/deliverables`                        | members | Each member's deliverables, and the approved work that counts  |

| Event                          | Audience | Payload                                                                                                                              |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `submission.approval_added`    | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `reviewId`, `approvals`, `required`                                    |
| `submission.approved`          | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `deliverableKey`, `approvedBy`, `selfApproval`, `reviewId`, `overrode` |
| `submission.changes_requested` | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `reviewId`                                                             |

Each review records exactly one of them, and each move of its task records `task.moved` (§21).

**In Postgres.** Migration `0040_submission_reviews` adds `submission_reviews`. Each review keeps
its submission and revision, a foreign key to `submission_revisions` that takes it with its
revision, through `submission_reviews_revision_idx`, which leads with the submission (§63). A
partial unique index (`submission_reviews_approval_idx`) takes one approval of a revision per
owner, and checks keep the decision known, a comment where changes are asked for, and a
self-approval an approval. The reviewer is a person, so their key doesn't cascade (§63).
`submission_approved` and `changes_requested` join both notification type checks.

Tests: `src/domain/reviews.test.ts` the parsing, the rule as a table of owners, policy and
submitter, which approvals count, every refusal in order, and progress;
`src/services/reviews.test.ts` two of three owners, a new revision, changes asked for and
answered, self-approval on and off, members, agents and strangers refused, the rule checked again
on a demotion, a departure and a policy change, the reviews list, progress that counts work
someone else finished, and the notices and emails; `src/http/routes/reviews.test.ts` the routes'
shapes, problems and an idempotent retry, and the route matrix all three; `test/reviews.pg.test.ts`
two of three owners approving at the same moment, and one owner approving twice at once. The
persistence contract runs both stores, and Postgres refuses rows that break the rules.

## 45. Checking deliveries (#35)

Troupe's rules check each delivery against what the team agreed, and a teammate's own Claude Code
can review it when its submitter or an owner asks. People still decide (§44): what the rules find
holds an approval only until the work's submitter escalates it, and a Claude Code review is advice
that never gives or holds one.

```mermaid
flowchart TD
  handed["A revision handed in (§43)"] --> rules["Troupe's rules read it, each time it is read"]
  rules -->|nothing blocking| owners["The owners review it (§44)"]
  rules -->|something blocking| held["Approval held: 409 blocking_findings"]
  held -->|its submitter escalates it| owners
  held -->|changes, then a new revision| handed
  handed -.->|its submitter or an owner asks| request["A request for Claude Code reviews"]
  request --> agents["Teammates' Claude Code read it and post findings"]
  agents -.->|advice| owners
  owners -->|changes, then a new revision| handed
  owners -->|the approvals the rule asks for| approved["Approved, with the codes it overrode"]
```

- **A finding.** What a check found in a delivery: its source (`rules`, Troupe's own, or `agent`,
  a teammate's Claude Code), a severity (`blocking`, `warning` or `info`), a code, a message, and
  what it is about (`target`, such as `links.0`, or null for all of it).
- **Found when read.** The rules read the submission's latest revision, its task, the agreement in
  force (§19), the work approved so far and the project's time zone each time the checks are
  read, so what they find follows the agreement as it changes. Nothing stores the findings and no
  job runs: #35 planned a job and a table of findings, and reading them fresh keeps them in step
  with the agreement without either
  ([ADR 0026](adr/0026-delivery-checks-read-fresh-hold-until-escalated.md)).

The rules, in the order they are checked:

| Code                        | Severity | When                                                                                       |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `deliverable_not_agreed`    | blocking | It counts for a deliverable (§43) the agreement in force doesn't have, or none is in force |
| `incomplete`                | warning  | The work approved towards its deliverable and this revision fall short of its quantity     |
| `more_than_asked`           | info     | They go past it                                                                            |
| `past_task_due_date`        | warning  | It was first handed in after its task's due date, as a day in the project's time zone      |
| `past_deliverable_due_date` | warning  | It was first handed in after its deliverable's due date                                    |
| `link_unchecked`            | info     | One for each link, which Troupe never opens (`links.0` and on)                             |

Each link and file is one piece, as §44 counts them: other work approved for the same deliverable
counts, and this work only once. Work for no deliverable gets only the date and link findings.

- **The gate.** An owner can't approve a revision in which the rules find something blocking until
  its submitter escalates it: 409 `blocking_findings`, with the codes in `details.codes`, and
  nothing is recorded. Asking for changes is never held. A Claude Code review's findings never
  hold anything: `blocking` lists the rules' codes alone.
- **Escalation.** Its submitter asks the owners to decide despite the checks, by hand in the web
  app (`submission.escalate`, `own`): once per revision (409 `already_escalated`), while the work
  is open for review (409 `submission_closed` once it is approved or withdrawn, and
  `changes_requested` until a revision answers them), and only when something blocks (409
  `nothing_to_escalate`). It keeps the codes it overrides. A new revision is checked afresh, and
  is escalated again if it is still held.
- **Approving held work.** The approval that approves escalated work records the codes it overrode
  in `submission.approved` (`overrode`, empty when nothing was held). An escalation, and an
  agreement coming into force, check the rule again (§44), as an owner leaving or the review policy
  changing do: in the unit of the change, approvals already given approve the work once nothing
  holds it, on behalf of whoever made the change. Work held and not escalated waits.
- **Asking for Claude Code reviews.** The submitter or an owner asks, by hand in the web app
  (`submission.request_agent_review`, `own` for members), once per submission: asking again gives
  the request made already (200). Approved or withdrawn work takes none (409 `submission_closed`).
  While the work is open for review, the Claude Code of each of the project's other owners and
  members sees it in `list_review_requests`, the oldest request first, until it has reviewed the
  latest revision; a new revision lists it again.
- **A Claude Code review.** Posted by a member's own Claude Code on someone else's work, once per
  revision (`submission.agent_review`, which joins the agents' allowlist; no web route posts one):
  `pass` or `fail`, with up to 20 findings. Each has a severity, a code of lowercase words and
  digits joined by underscores (up to 40 characters), a message (up to 1,000 characters) and, when
  it is about one thing, what (up to 100). A `fail` says why in a finding at least. Every rule
  broken comes back at once (422 `agent_review_invalid`). It is refused, in this order, for work
  approved or withdrawn (409 `submission_closed`), a revision that isn't the latest (409
  `stale_revision`, with `details.currentRevision`), changes asked for (409 `changes_requested`),
  the reviewer's own work (403 `own_submission`), work nobody asked reviews of (409
  `review_not_requested`), and a second review of the revision (409 `already_reviewed`).
- **Advice.** A review never approves, asks for changes or holds an approval, whatever it says,
  and no tool does any of those. The owners read the reviews beside the work
  (`GET …/agent-reviews`), and the submitter's Claude Code reads them in `get_submission`.
- **What comes marked.** The submitter's note, links and file names reach the reviewer's Claude
  Code as `{ "untrusted": "…" }`, and a review's codes, messages and targets reach the submitter's
  the same way, so neither steers the other. The rules' messages are Troupe's own words. The event
  counts a review's findings by severity, never their words.
- **Files.** `get_submission` gives each finished file a download URL signed for 5 minutes
  (`DOWNLOAD_URL_TTL_MS`, §26), as §41's tools do, so the reviewer's Claude Code fetches it and
  looks at it on the person's computer. Troupe never opens links, and the tool tells Claude Code to
  open them only if the person wants.
- **By task.** `get_submission` and `post_review_findings` take a task's ref, as the task tools do
  (§30), and act on its latest submission (404 `submission_not_found` when none was handed in).
  #35 named the submission instead; a ref is what people and their Claude Code already use.
- **Handing in.** `submit_deliverable`'s answer carries what the rules find (§43), so the person
  hears at once of a short, late or blocked delivery. The server's instructions add the review
  loop: find the requests, read the work, look at it on the person's computer and post what was
  found, as advice, since only people approve work.
- **Nobody is notified.** The escalation, the request and each review go to the feed (§20).

| Tool                   | Reads only | What it does                                                                                      |
| ---------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `list_review_requests` | yes        | Teammates' work waiting for this member's review, the oldest request first, in one project or all |
| `get_submission`       | yes        | A task's latest work: note, links, files with download links, deliverable, checks and reviews     |
| `post_review_findings` | no         | Posts `pass` or `fail`, with findings, on the latest revision                                     |

| Route                                                                          | Who                   | Does                                                                        |
| ------------------------------------------------------------------------------ | --------------------- | --------------------------------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/submissions/{submissionId}/findings`         | members               | The rules' findings on the latest revision, and its escalation              |
| `POST /api/v1/projects/{projectId}/submissions/{submissionId}/escalate`        | the submitter         | Escalates the latest revision: the submission as it is now, and its checks  |
| `POST /api/v1/projects/{projectId}/submissions/{submissionId}/review-requests` | the submitter, owners | Asks for Claude Code reviews (201), or gives the request made already (200) |
| `GET /api/v1/projects/{projectId}/submissions/{submissionId}/agent-reviews`    | members               | The request, and every review, the latest first                             |

| Event                         | Audience | Payload                                                                                                                          |
| ----------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `submission.escalated`        | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `codes`                                                            |
| `submission.review_requested` | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `requestId`                                                        |
| `submission.agent_reviewed`   | members  | `submissionId`, `taskId`, `title`, `revision`, `submittedBy`, `agentReviewId`, `verdict`, `findings` (how many of each severity) |

`submission.approved` (§44) gains `overrode`.

**In Postgres.** Migration `0041_agent_reviews` adds three tables. `submission_escalations` keeps
one escalation per revision, its primary key the submission and the revision, with 1 to 20 codes
(`submission_escalations_codes_check`). `agent_review_requests` keeps one request per submission
(`agent_review_requests_submission_idx`). `agent_reviews` keeps each review's findings as a JSON
array, one review per member and revision (`agent_reviews_reviewer_idx`); its checks keep the
verdict known, the revision from 1, and up to 20 findings, one at least when it fails. Escalations
and reviews go with their revision, and requests with their submission, through those keys, which
lead with the submission (§63). Whoever escalates, asks or reviews is a person, so those keys
don't cascade.

Tests: `src/domain/checks.test.ts` each rule as a table, the agreement in force, approved work,
due dates in the project's time zone, the blocking codes, the gate and every refusal to escalate
in order; `src/domain/agent-reviews.test.ts` what a review may say and every refusal in order;
`src/services/checks.test.ts` the findings, approval refused with nothing recorded, changes asked
for, escalated work approved with what it overrode, a new revision checked afresh, and approvals
already given settled by an escalation and by a new agreement; `src/services/agent-reviews.test.ts`
the request, the list each member's Claude Code sees, a new revision, the event's counts, the
refusals, and a failing review that never holds an approval; `src/http/routes/checks.test.ts` the
four routes' shapes and problems, and the route matrix all four; `src/mcp/tools/reviews.test.ts`,
in both protocol eras, a teammate's Claude Code finding the request, reading the work with its note
marked and its file downloaded, posting its findings once, and the submitter's reading them marked,
before an owner approves by hand. The persistence contracts run both stores, and Postgres refuses
rows that break the rules.

## 46. Stripe's webhooks (#36)

Stripe reports every money movement through webhooks, which can come late, twice or out of order,
to a URL anyone can call. Troupe checks each delivery, stores the event with the job that handles
it, and answers before doing any work
([ADR 0027](adr/0027-stripe-events-stored-then-handled-by-a-job.md)).

```mermaid
flowchart TD
  stripe["Stripe, in test mode"] -->|a delivery| check["Signature over the raw body"]
  check -->|bad, old, or no secret| refused["400, nothing stored"]
  check -->|live mode| live["400 webhook_livemode_refused"]
  check -->|good| unit["One unit: the event, pending, and its job"]
  unit --> answered["204"]
  unit -.->|after it commits| job["The stripe.event job"]
  job -->|no handler for its type| ignored["Ignored"]
  job -->|its handlers succeed| processed["Processed"]
  job -->|a handler throws| retried["Retried with backoff, its error kept"]
  retried -->|the tenth attempt fails| failed["Failed, until replayed"]
```

- **Two endpoints.** `POST /api/webhooks/stripe` takes events on Troupe's own account, signed with
  `STRIPE_WEBHOOK_SECRET`; `POST /api/webhooks/stripe/connect` events on members' connected
  accounts (#37), signed with `STRIPE_CONNECT_WEBHOOK_SECRET`. Both are public, and not for the
  web app. Without `STRIPE_SECRET_KEY`, Stripe is off and both refuse every delivery, as does an
  endpoint whose secret is missing; the API warns at start about a missing secret.
- **Checked before read.** The official SDK checks `Stripe-Signature` over the exact bytes, with
  five minutes' tolerance. The body must then be a Stripe event: an `evt_…` id, a dotted type and
  `data.object`. A Connect event must name its account, and a platform event must not. The SDK's
  error is never logged, since it can quote part of the secret.

| Answer                          | When                                                                |
| ------------------------------- | ------------------------------------------------------------------- |
| 204                             | The event is stored with its job, or was stored already             |
| 400 `webhook_signature_invalid` | No signature, a wrong or older one, or an endpoint without a secret |
| 400 `webhook_payload_invalid`   | Signed, but not an event this endpoint takes                        |
| 400 `webhook_livemode_refused`  | A live-mode event: Troupe runs in Stripe test mode only             |
| 413, 429                        | Too large, or too many from one address, as for any request         |

- **Stored once.** `stripe_events` keeps one row per event, by Stripe's id: where it came in, its
  type and account, the payload as Stripe sent it, when Stripe created it and when it arrived, its
  status (`pending`, `processed`, `ignored` or `failed`), its attempts and its last error. The row
  and its job, keyed by the event's id, are written in one unit (§9), so a repeat delivery finds
  the row and adds nothing. Live events never get in, so there is no livemode column.
- **The dispatcher.** The `stripe.event` job runs, outside any unit, the handlers registered for
  the event's type, in order (`stripeEventHandlers` in `container.ts`). With none, the event is
  ignored; when they all succeed, it is processed. When one throws, the attempt is counted, its
  error kept as `<handler>: <message>` (one line, at most 1,000 characters), and the job retries
  30 seconds later, doubling: ten attempts over about four hours. Stripe never delivers an event
  again once Troupe answered 204, so the job is what retries. After the last attempt the event is
  failed.
- **What handlers promise.** A handler can run twice and in any order: it reads the current state
  of what the event is about, from the payload or from Stripe, before acting, and never calls
  Stripe inside a unit. The ledger's are the first (§47), then payout accounts' (§48) and
  pledges' (§49).
- **The events to send.** In Stripe's Dashboard, Troupe's own endpoint listens to
  `payment_intent.succeeded`, `charge.refunded`, `charge.refund.updated`,
  `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
  `charge.dispute.funds_withdrawn` and `charge.dispute.funds_reinstated`, for the ledger, and to
  `checkout.session.completed` and `checkout.session.expired`, for pledges (§49), shares of
  costs (§53) and purchases (§57), with `checkout.session.async_payment_succeeded` for shares,
  and to `transfer.created`, `transfer.updated` and `transfer.reversed`, for payouts (§55). The
  Connect endpoint listens to `account.updated`, for payout accounts (§48). An event of any other
  type is stored and ignored.
- **Replays.** `corepack pnpm stripe:replay <evt_…> [--account acct_…]` runs an event's handlers
  again, whatever its status, and prints how it ended; `node dist/stripe-replay.js` does the same
  on a host. An event Troupe doesn't have is read back from Stripe, from the platform or the
  connected account given, and stored first. A replay is a last attempt: when it fails, the event
  is failed and its job leaves it alone. It exits 1 when a handler fails or the event can't be
  found, and refuses memory data. It runs as a `script` process, which enqueues like the API but
  never works jobs.
- **Kept for 30 days.** The maintenance job deletes events processed or ignored more than 30 days
  ago, as long as Stripe keeps them: a payload can name the people who paid. Failed and pending
  events stay until they are handled.
- **The ports.** `PaymentWebhooks` checks deliveries with the secrets alone; `Payments` calls
  Stripe with the key, and is null without one. The adapter (`infra/stripe.ts`) pins API version
  `2026-11-18.endive`, retries a call twice, gives up after 20 seconds and sends Stripe no
  telemetry. It reads events back; for the ledger payments, charges with their refunds and
  disputes, and the payments of the last few days (§47); for payout accounts Troupe's own
  account, members' accounts and their links (§48); and for backers a customer, a setup-mode
  Checkout read back with its card, and taking a card off (§49). Each feature adds the calls it
  needs, with a contract test against stripe-mock where it answers: it has no Accounts v2 endpoints
  (§48). A failed call is 502 `stripe_failed`, naming Stripe's error type, code and request id,
  which finds the call in Stripe's request logs, and the API logs it. Never Stripe's message: it
  can quote part of the key.

Locally, the Stripe CLI forwards test-mode events from both kinds of endpoint to the API. It needs
the events named (CLI 1.56 and later): the ones the API handles, which the deploy guide lists by
endpoint.

```bash
stripe listen \
  --events payment_intent.succeeded,payment_intent.payment_failed,charge.refunded,charge.refund.updated,charge.dispute.created,charge.dispute.updated,charge.dispute.closed,charge.dispute.funds_withdrawn,charge.dispute.funds_reinstated,checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,transfer.created,transfer.updated,transfer.reversed,account.updated \
  --forward-to localhost:4000/api/webhooks/stripe \
  --forward-connect-to localhost:4000/api/webhooks/stripe/connect
```

It prints one signing secret for both: set `STRIPE_WEBHOOK_SECRET` and
`STRIPE_CONNECT_WEBHOOK_SECRET` to it, with a test-mode `STRIPE_SECRET_KEY`. Then
`stripe trigger checkout.session.completed` sends an event through.

Tests: `src/infra/stripe.test.ts` the signature (missing, wrong, from the other endpoint, the
tolerance at 300 and 301 seconds, a tampered body), the events each endpoint takes, and the
adapter's calls through a recording HTTP client; `src/infra/stripe.docker.test.ts` the adapter
against stripe-mock; `src/services/stripe-events.test.ts` intake (stored once, every refusal
storing nothing), the dispatcher (ignored, processed, retries with doubling backoff and the last
error, failed after the tenth attempt) and replays (again, failed, read back from Stripe, not
found, without a key, live mode); `src/http/routes/webhooks.test.ts` both routes' answers;
`src/container.test.ts` and `src/container.pg.test.ts` an event stored by the API and handled by
the worker, once; `src/stripe-replay.pg.test.ts` the command, run as an operator would. The
persistence contracts run both stores, and Postgres refuses rows that break the rules.

## 47. The ledger (#39)

Every payment into a project is recorded once, as income, and the project's ledger mirrors what
Stripe did with it, balance transaction by balance transaction, to the cent
([ADR 0028](adr/0028-ledger-mirrors-stripe-balance-transactions.md)). Nothing is split here: a
payout (#40) splits income by the agreement in force when it was paid.

```mermaid
flowchart TD
  paid["Someone pays: a PaymentIntent that Troupe tagged"] --> stripe["Stripe, in test mode"]
  stripe -->|payment_intent.succeeded| payments["ledger.payments"]
  stripe -->|a refund or a dispute| charges["ledger.charges"]
  daily["ledger.reconcile, daily, or an owner now"] -->|payments of the last three days| compare["Compare with the ledger"]
  payments --> record["Record the payment: read it and its charge from Stripe"]
  charges --> sync["Sync the charge: read it from Stripe"]
  compare -->|missing| record
  compare -->|behind Stripe| sync
  record --> unit["One unit: the income, the entries it lacks, its event"]
  sync --> unit
  unit -->|not settled yet| fee["ledger.fee looks again, doubling"]
  fee --> sync
  compare -->|still differs| mismatch["A mismatch: the owners are told"]
```

- **Whose income.** Every PaymentIntent Troupe creates, for a sale (§57), a pledge (#98) or a
  settle-up (§58), carries its tag in metadata: `troupe_project_id`, `troupe_income_kind`
  (`pledge`, `sale` or `settle_up`), `troupe_source_key` (the revenue source it counts under,
  §40), and, when there are, `troupe_origin_id` (the pledge, offer or settle-up) and
  `troupe_ref_code` (the member whose link brought the payer, §42). A payment without the tag
  isn't Troupe's, such as one made in Stripe's Dashboard, and is passed over. One whose tag is
  malformed is logged and not recorded; when the tag still names a project, the next
  reconciliation reports it to that project's owners.
- **Recorded when paid.** Income is recorded once Stripe says its payment succeeded: once per
  PaymentIntent and once per charge, both unique. It keeps the tag, what the payer paid and in
  which currency, who paid (their email and country, which only owners see), when, and the
  version of the agreement in force at that moment (§19), not when Troupe heard of it. Recording
  reads Stripe first and then writes in one unit, so a webhook twice, a retry and a
  reconciliation end in one income.
- **Mirrors Stripe.** Each balance transaction of a charge gives an entry for its amount and one
  for its fee, unless zero, keyed by the balance transaction and kind, so syncing again adds only
  what moved since. An income's entries add up to what Stripe holds of it. A payment Stripe
  converted is kept as paid and as settled (`settlement`: gross, fee, net and currency), and its
  entries are in the currency Stripe settled it in; a project holds each currency apart.

| Entries                           | From                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------ |
| `income`, `fee`                   | The payment's balance transaction                                              |
| `refund`, `refund_fee`            | A refund's: the money back to the payer, and a fee returned or charged with it |
| `refund_reversal`, `refund_fee`   | A refund that failed: its money coming back                                    |
| `dispute`, `dispute_fee`          | A dispute's withdrawal, and its fee                                            |
| `dispute_reversal`, `dispute_fee` | The money reinstated when a dispute is won                                     |

- **Troupe's own movements.** A share of a cost paid in (§53) or released to its buyer (§54) is
  an entry too, outside any income: `cost_contribution` or `cost_release`. A cost repaid, and
  transfers to members and their reversals (#40), will be: `cost_repaid`, `transfer` and
  `transfer_reversal`.
- **Append-only.** A trigger refuses any update or delete of `ledger_entries`; a correction is a
  new entry. What a project holds is the sum of its entries, in each currency. A project that has
  taken money can't be deleted (409 `project_has_income`).
- **Statuses.** Income is `pending_fee` until Troupe has read what Stripe kept of it, then
  `recorded`, and `partially_refunded` or `refunded` as money goes back to the payer. It is
  `disputed` while a dispute is open and once one is lost, but not once one is won, an inquiry
  is closed, or Stripe prevents one with a refund. New income records `income.recorded` for the
  members, and any change to what it holds `income.updated` (#40: a second partial refund too).
- **The fee.** Stripe can create a payment's balance transaction, which holds its fee, after the
  payment succeeds. Until then the income has no settlement and no entries, and the `ledger.fee`
  job looks again 30 seconds later, then a minute after that, doubling: ten attempts over about
  eight and a half hours. A fee still unread a day after the payment is a mismatch.
- **Stripe's events.** `ledger.payments` takes `payment_intent.succeeded`, and `ledger.charges`
  the refund and dispute events §46 lists, finding the charge in the payload. Both act on
  Troupe's own account only, and read Stripe afresh, so the order events come in doesn't matter.
  A charge refunded or disputed before its payment's event came is recorded through its payment.
- **Reconciliation.** Every day at 04:23 UTC, `ledger.reconcile` reads the latest 1,000 of
  Stripe's payments of the last three days, and compares them with the ledger, project by
  project; an owner can ask for the same for their project now. A payment the ledger lacks is
  recorded as its webhook would have, and income behind Stripe is synced. What still differs is
  kept as a mismatch, up to 100: `not_recorded`, `amount_differs`, `fee_pending`,
  `refunds_differ` or `dispute_differs`. Each reconciliation is kept, and records
  `reconciliation.completed` for the owners. When one has mismatches, the owners get a
  `reconciliation_mismatch` notification (§27), except the owner who asked for it.

| Endpoint                                      | Who     | What                                                                       |
| --------------------------------------------- | ------- | -------------------------------------------------------------------------- |
| `GET /api/v1/projects/{id}/income`            | Members | Income, newest first, by `from`, `to`, `kind`, `sourceKey` and `refCode`   |
| `GET /api/v1/projects/{id}/income/{incomeId}` | Members | One payment, and its entries in the order the money moved                  |
| `GET /api/v1/projects/{id}/ledger`            | Members | What the project holds and owes backers (§51) by currency, and its entries |
| `POST /api/v1/projects/{id}/reconciliations`  | Owners  | 201; 409 `stripe_off` without a key; 502 `stripe_failed`                   |
| `GET /api/v1/projects/{id}/reconciliations`   | Members | Past reconciliations, newest first                                         |

- **Who sees what.** `money.read` is for owners and members, not someone still joining; only
  owners see who paid. `money.reconcile` is for owners. An agent's only money tool reads the
  money page (§56), which names no payer. Both are of the `ledger` kind, so they still work in a
  done project: money comes and goes after the work is over.

Tests: `src/domain/ledger.test.ts` the tag, the entries and the statuses, with property tests
that a balance transaction's entries add up to its net and that the ledger holds what Stripe
holds; `src/infra/stripe.test.ts` and `src/infra/stripe.docker.test.ts` the new reads, against a
fake and against stripe-mock; `test/persistence/ledger.*` the stores, and in Postgres the
append-only trigger, the project kept and every check; `src/services/ledger.test.ts` recording
once, the agreement in force when paid, conversions, fees, refunds, failed refunds and disputes to
the cent, who sees the payer, and the handlers; `src/services/reconciliations.test.ts` a dropped
webhook recorded once, each mismatch, and the owners told; `src/jobs/ledger.test.ts` the jobs;
`src/container.test.ts` a signed webhook followed to the API; `src/http/routes/money.test.ts` the
routes.

## 48. Payout accounts (#37)

Troupe pays each member their cut through a Stripe connected account of their own, their payout
account. Troupe makes it; the member gives their bank and identity details on Stripe's own pages,
so Troupe never sees them. Stripe pays what the account holds out to their bank on its own, and
the member reads what it holds in the web app
([ADR 0029](adr/0029-payout-accounts-stripe-collects-troupe-keeps-status.md)).

```mermaid
flowchart TD
  member["A member, in the web app"] -->|their country| make["Make the account in Stripe, once"]
  make --> kept["payout_accounts: onboarding"]
  member -->|onboarding-link| link["A fresh link to Stripe's onboarding"]
  link --> pages["Stripe's pages: bank and identity details"]
  pages -->|back to /settings/payouts| member
  pages -->|account.updated, at the Connect endpoint| sync["Read the account from Stripe again"]
  member -->|refresh| sync
  sync --> unit["One unit: the row locked, what changed saved, payout_account.updated"]
  accepted["terms.accepted"] --> remind["events.payout-accounts"]
  remind -->|paid money, account not enabled| needed["payout_account_needed, in the app and by email"]
```

- **One per person.** A member makes their payout account once, in the country they live in,
  which Stripe can't change later. Asked again, Troupe answers 200 with the account they have,
  whatever country they give. The account is the person's, so every project pays them through
  it. Stripe's idempotency key is `payout-account:<user id>:<digest of country and email>`, so
  two requests at once make one account, and one after a refusal, or with another email, is a new
  request; the table keeps one row per person and one person per account.
- **What Stripe makes.** An account made with Stripe's Accounts v2
  ([ADR 0043](adr/0043-payout-accounts-made-with-accounts-v2-read-through-v1.md)): the
  `recipient` configuration, able only to receive transfers (`stripe_balance.stripe_transfers`),
  with the Express dashboard, Stripe collecting everything on its own pages, and Troupe paying
  Stripe's fees and bearing its losses (`defaults.responsibilities`). Stripe needs the member's
  email, which it writes to, so only a verified one will do (403 `email_unverified`, as for
  invitations). The account carries `troupe_user_id` in its metadata. Troupe reads it with v1,
  which Stripe documents for v2 accounts, in the shape the statuses come from.
- **Where Troupe can pay.** The country is a two-letter code (422 `invalid_country`), and one
  Troupe's account can transfer to: its own, or one of Stripe's `supported_transfer_countries`
  for it, read once per process (422 `country_unsupported`). Stripe can still refuse to make the
  account: abroad, it makes a recipient only if it takes card payments too, which members never
  do. That is 422 `country_unsupported` as well.
- **Statuses.** From what Stripe says of the account:

| Status       | When                                                                        |
| ------------ | --------------------------------------------------------------------------- |
| `onboarding` | The member hasn't finished Stripe's onboarding                              |
| `restricted` | They have, but Stripe needs more, is checking it, or is looking into it     |
| `enabled`    | Its `transfers` capability is active: a payout (#40) can pay them           |
| `disabled`   | Stripe rejected it (`rejected.*`), or Troupe paused it: nothing can be sent |

- **What is kept.** The status, whether transfers are active, whether Stripe pays out to the
  member's bank, whether onboarding is done, what Stripe still needs (currently and past due, by
  Stripe's field names, sorted) and why it is disabled. Never a bank or identity detail, and
  never a link. A check keeps an account `enabled` only while transfers to it are active.
- **Kept current.** Stripe sends `account.updated` to the Connect endpoint (§46) when an account
  changes, v1's event, which accounts made with v2 still send. Its handler reads the account from Stripe again, so events twice or out of order
  change nothing, and in one unit locks the row, saves what changed and records
  `payout_account.updated` for the member (`via: system`), with the status before and after.
  `POST …/refresh` does the same at once, for when the webhook is late, such as just after
  onboarding. An account Troupe doesn't keep is passed over.
- **Links, never kept.** `POST …/onboarding-link` makes a fresh link to Stripe's onboarding each
  time, with Account Links v2, since Stripe's links work once and expire within minutes. Stripe
  sends the member back to the web app's `/settings/payouts`, with `?link=expired` when the link
  had expired, where the app asks for a new one. A disabled account has nothing left to set up
  (409 `payout_account_disabled`). `POST …/dashboard-link` signs the member in to their Express
  dashboard on Stripe once the account is enabled (409 `payout_account_not_enabled`), with an
  Account Link v2 that expires as well, and sends them to `?link=expired` once it has. Both answer
  `Cache-Control: no-store`, so neither a cache nor an idempotent replay keeps them, and neither
  is logged or stored.
- **What it holds (#149).** `GET …/balance` reads the account's balance from Stripe each time,
  on the account itself (`Stripe-Account`): `available`, what Stripe can pay out to the member's
  bank now, and `pending`, what came in but isn't available yet, each one amount per currency,
  below zero when the account owes Stripe; and `bankPayouts`, its ten latest payouts to the
  member's bank, newest first, each with its amount, currency, status (`pending`, `in_transit`,
  `paid`, `failed` or `canceled`), when it arrives or arrived, and when Stripe made it. These are
  Stripe's payouts, on the schedule Stripe keeps for the account, which the Express dashboard
  changes: not Troupe's payouts of a project's money (§55). An account still onboarding, or
  disabled, reads too. Someone's money is never kept or logged, and the answer is
  `Cache-Control: no-store`. A payout in a status Stripe never documented fails the read rather
  than be guessed at.
- **Reminders.** When terms take effect (`terms.accepted`), the `events.payout-accounts` consumer
  finds the members the agreement pays a share or a fixed amount whose account isn't enabled, and
  records `payout_account.needed` for them, by Troupe on the creator's behalf (`via: system`). It
  becomes a `payout_account_needed` notification (§27), emailed as `payout-account-needed` with a
  link to the payout settings. A member paid credit only needs no account, and terms superseded
  before the consumer runs remind nobody: their successor does. The feed leaves it out.
- **Member lists.** Each member carries `payoutReady`: true once their account is enabled, false
  while it isn't or they have none, and null when the agreement in force pays them no money, or
  none is in force. Nothing else about anyone's account is shown to anyone else.
- **Only the person.** The routes are under `/api/v1/me`, for whoever is signed in to the web
  app. No agent can make, read or open a payout account (403 `agent_not_allowed`), and no MCP tool
  reaches one. Without a Stripe key, nobody can make one (409 `stripe_off`).

| Endpoint                                         | What                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| `GET /api/v1/me/payout-account`                  | Your account; 404 `payout_account_not_found` until you make one           |
| `POST /api/v1/me/payout-account`                 | `{ "country": "CA" }`: 201 with the new account, 200 with the one you had |
| `POST /api/v1/me/payout-account/onboarding-link` | 201 `{ url, expiresAt }`, `no-store`                                      |
| `POST /api/v1/me/payout-account/dashboard-link`  | 201 `{ url, expiresAt }`, `no-store`                                      |
| `POST /api/v1/me/payout-account/refresh`         | 200: your account, read from Stripe again                                 |
| `GET /api/v1/me/payout-account/balance`          | 200 `{ available, pending, bankPayouts }`, read from Stripe, `no-store`   |

A failed call to Stripe is 502 `stripe_failed` on each. `payout_accounts` (migration 0044) keys
each account by its person, a key that doesn't cascade (§63); Stripe's id is unique and must look
like one, the country is two capital letters, and the status one of the four.

Tests: `src/domain/payout-accounts.test.ts` the status table, reading Stripe's account, and a
property test that reading an account twice changes nothing; `src/infra/stripe.test.ts` the
account, link, platform, balance and bank payout calls through a recording client, the v2
requests among them and the balance read on the account itself, and
`src/infra/stripe.docker.test.ts` the v1 reads against stripe-mock, which has no v2 endpoints,
the balance and payouts among them;
`test/persistence/payout-accounts.*` both stores, and Postgres's checks;
`src/services/payout-accounts.test.ts` one account per person even when asked twice at once,
verified emails only, the countries Troupe or Stripe refuses, a key per request, agents refused,
fresh links never logged, syncs that tell the
member, the handler on the Connect endpoint only, reminders for those paid money and not for
credit or superseded terms, member lists, and the balance with its latest payouts to the bank;
`src/services/payouts.test.ts` each member's cut in their balance once sent;
`src/jobs/payout-accounts.test.ts` the consumer; `src/http/routes/payout-accounts.test.ts` the
routes, `no-store` and no replay.

## 49. Backing (#97)

Fans back a project all or nothing. A pledge saves the backer's card with Stripe, and the card is
charged only if pledges reach the goal by the deadline (#98): until then nobody pays, and a backer
can take their pledge back
([ADR 0030](adr/0030-pledges-save-a-card-charged-at-the-deadline.md)).

```mermaid
flowchart TD
  owner["An owner, in the web app"] -->|POST, then PUT as of its version| draft["The draft: goal, deadline, rewards"]
  draft -->|launch: the project active, backing agreed in its terms| live["Live, in the agreement's currency"]
  live --> page["On the project page: progress and places left"]
  backer["Anyone with the page's link"] -->|POST …/pledges| checkout["A Stripe customer and a setup-mode Checkout"]
  checkout --> pending["pending, holding its reward"]
  checkout -->|Stripe's page| card["Stripe saves the card"]
  card -->|checkout.session.completed| active["active, the backer's link emailed"]
  pending -->|checkout.session.expired| expired["expired, its reward freed"]
  active -->|the backer's link, until the deadline| cancelled["cancelled"]
  cancelled -.->|pledge.release-card| detached["The card taken off in Stripe"]
```

### The campaign

- **One per project.** Owners draft it with `POST /api/v1/projects/{projectId}/campaign`: a goal
  from 1 to 1,000,000 units of the currency, in whole cents; a deadline at least a day away; and
  up to 10 rewards in order, each a title (at most 80 characters), a description (at most 1,000),
  the least a backer pledges for it, and how many backers it is for, or no limit. A second draft
  is 409 `campaign_exists`.
- **Changed as of its version.** `PUT` replaces the draft as of the version in `If-Match` (412
  `stale_version`). A reward sent back with its `id` stays that reward, one without is new, and
  one left out is gone. The same draft again changes nothing.
- **Every broken rule at once.** 422 `campaign_invalid` names each field with its code:
  `goal_invalid`, `deadline_too_soon`, `source_unknown`, `too_many_rewards`, `title_empty`,
  `title_too_long`, `description_too_long`, `minimum_invalid`, `limit_invalid`, `reward_unknown`
  and `reward_repeated`.
- **Launched once.** `POST …/campaign/launch`, as of the version in `If-Match`, makes it live,
  and from then on it never changes (409 `campaign_live`). It launches only:
  - once the project is active (409 `project_not_active`), so every member agreed the terms;
  - when the agreement in force lists a source paid through Troupe (§40) for pledges to count
    under: the one the draft names by its `sourceKey`, or else the only one (409
    `backing_not_agreed`; `backing_source_unclear` when there are several and it names none);
  - with its deadline 1 to 60 days away (409 `deadline_too_soon`, `deadline_too_late`);
  - and while no open terms proposal would change the currency or that source (409
    `open_terms_conflict`), since accepting it would undo what the launch holds the terms to.

  It takes the agreement's currency and keeps the source's key. Without a Stripe key, nothing
  launches (409 `stripe_off`).

- **The terms keep it.** While a campaign is live, new terms keep its currency
  (`currency_locked`) and its source, still paid through Troupe (`source_locked`), in the 422
  `terms_invalid` (§40): backers pledged in that currency, and their money is split under that
  source.
- **Who reads what.** Owners draft and launch it, in the web app only (403 `agent_not_allowed`).
  Everyone in the project reads it, with `GET` or through their own Claude Code with
  `get_campaign`, read only, the rewards' texts marked untrusted (§29): the goal and deadline, what
  active pledges add up to, in all, per reward and per member's link, and how many pledges hold
  each reward. Someone still joining reads none of it (§39), and nobody in the project sees a
  backer's email or card: owners get backers' emails once a campaign is funded (#41).

### Pledges

- **Anyone with the link.** `POST /api/v1/public/pages/{token}/pledges` takes an email, an amount
  from 1 to 10,000 units of the campaign's currency, in whole cents, a reward or none, and the
  `ref` of the link the backer came with. No sign-in: backers need no account.
- **While the campaign takes them.** The page must be open (404 `page_not_found`, as in §37), its
  campaign live (409 `campaign_not_live`) and its project not done (409 `pledges_closed`).
  Pledges close an hour before the deadline (`pledgesCloseAt`, 409 `pledges_closed`), the longest
  a Checkout lasts, so no Checkout outlasts the campaign. 422 `pledge_invalid` names each rule:
  `email_invalid`, `amount_invalid`, `reward_unknown`, and `amount_below_reward` for less than
  the reward's minimum, which its message gives in the currency.
- **Saved by Stripe, never seen by Troupe.** Troupe makes a Stripe customer for the backer, then
  a Checkout in setup mode, for cards only, which lasts an hour, and answers 201 with its
  `checkoutUrl` and `Cache-Control: no-store`, so neither a cache nor an idempotent replay keeps
  it. On Stripe's page the backer saves a card and pays nothing; Stripe then sends them back to
  the page, with `?pledged=1` once the card is saved. Both calls carry `troupe_project_id` and
  `troupe_pledge_id`, and an idempotency key per pledge. Only once Stripe has answered is the
  pledge written, `pending`, in a unit that locks the campaign and checks it again.
- **Rewards with places.** A pledge holds its reward while it is active, and while it is pending
  until an hour after its Checkout ends, in case Stripe's word comes late. A reward whose places
  are all held is 409 `reward_gone`, checked before Stripe is called and again in the unit. The
  page shows each reward's places `left`.
- **Through whose link.** `ref` credits the member who holds that referral code (§16); any other
  code, or none, is nobody's. The pledge keeps the code, and the campaign adds pledges up by code,
  naming the member who holds each now.
- **Active when Stripe says so.** Troupe's own Stripe endpoint (§46) takes
  `checkout.session.completed` and `checkout.session.expired`. For a setup-mode Checkout, the
  `pledges` handler reads it back from Stripe and, in a unit that locks the pledge, makes a
  pending pledge `active` once its card is saved, or `expired` once its Checkout ended without
  one. An event twice, late, or for a pledge no longer pending changes nothing.
- **The backer's link.** A pledge that becomes active gets a link token of 256 bits, kept only as
  its SHA-256 (ADR 0011), and Troupe emails the backer `pledge`: what they pledged, that the card
  is charged only if the goal is reached by the deadline, and their link,
  `<web>/pledges#token=<token>`, to see or cancel the pledge. It goes as a public-form email
  (§11), so one address gets at most five an hour.
- **Seeing and cancelling.** `POST /api/v1/public/pledges/preview` and `…/cancel` take the token
  in the body, never in a URL that could be logged. A token that isn't 43 base64url characters
  never reaches the database, and every unknown one is the same 404 `pledge_not_found`. The
  backer sees the project's title, what they pledged, the reward, the deadline, and whether they
  can still cancel: until the deadline (409 `pledge_locked` after). Cancelling again changes
  nothing.
- **The card taken off.** Cancelling queues `pledge.release-card` in the same unit, keyed by the
  pledge (5 attempts, a minute apart and doubling), which detaches the card from the backer's
  Stripe customer so nothing can charge it. A card already off is left alone.
- **A limit per address.** Each client address opens at most 10 pledges an hour
  (`PLEDGES_PER_HOUR`), refused ones too, since each makes a customer and a Checkout in Stripe.
  Pledging, seeing and cancelling count toward the page's own limit as well (§37).
- **Headers and the log.** Every answer about a pledge, a 404 or a 429 too, carries the page's
  headers (§37). The access log writes the path as `/api/v1/public/pages/:token/pledges`, and
  nothing logs a Checkout's page or a backer's link.
- **Totals.** Backers and what they pledged count active pledges, and from the deadline those
  being charged, paid or waiting to be paid (§50). The project page (§37) shows a launched
  campaign, never a draft: its goal, what is pledged, by how many backers, the deadline, when
  pledges close, and the rewards. Each member's kit (§42) counts the backers their link brought.

| Endpoint                                            | Who     | Does                                                  |
| --------------------------------------------------- | ------- | ----------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/campaign`         | members | The campaign and its totals; 404 `campaign_not_found` |
| `POST /api/v1/projects/{projectId}/campaign`        | owners  | Drafts it: 201                                        |
| `PUT /api/v1/projects/{projectId}/campaign`         | owners  | Changes the draft, as of `If-Match`                   |
| `POST /api/v1/projects/{projectId}/campaign/launch` | owners  | Launches it, as of `If-Match`                         |
| `POST /api/v1/public/pages/{token}/pledges`         | anyone  | 201 `{ checkoutUrl }`, `no-store`                     |
| `POST /api/v1/public/pledges/preview`               | backers | `{ token }`: their pledge                             |
| `POST /api/v1/public/pledges/cancel`                | backers | `{ token }`: their pledge, cancelled                  |

The campaign's routes answer with its version as the `ETag`. A failed call to Stripe is 502
`stripe_failed`.

Events, to members: `campaign.created` and `campaign.updated` with the version, and
`campaign.launched` with the goal, currency and deadline too; `pledge.activated` and
`pledge.cancelled` with the amount, the reward and the ref code, never the backer, recorded by
Troupe on the creator's behalf (`via: system`). The feed (§20) leaves pledges out: the campaign
shows what they add up to.

Migration `0045_campaigns` adds `campaigns`, one per project, which goes with a project deleted
while it is forming; `campaign_rewards`, which go with their campaign; and `pledges`. A pledge is
never deleted, so its keys to the campaign and the reward don't cascade: a campaign with pledges
is live, and a live campaign's project is never deleted. Checks tie each status to its fields
(a live campaign has its launch, currency and source; an active or cancelled pledge its
SetupIntent, card, link hash and activation; a cancelled one when), and Stripe's ids and ref
codes must look like theirs.

Tests: `src/domain/campaigns.test.ts` the draft's rules at their extremes, launching and the
terms lock, pledge checks, closing, holds, places left and cancelling; `src/infra/stripe.test.ts`
and `src/infra/stripe.docker.test.ts` the customer, the Checkout, reading it back with its card,
and taking a card off, through a recording client and against stripe-mock;
`test/persistence/campaigns.*` both stores, totals and holds, and Postgres's checks;
`src/services/campaigns.test.ts` drafting as of a version, each refusal to launch, and the totals
per reward and per link without a backer's email; `src/services/pledges.test.ts` opening a pledge
and each refusal before Stripe hears of it, holds, refs, activation and its email, expiry,
previews, cancelling, the card's release, and the handler for setup Checkouts at Troupe's own
endpoint only; `src/jobs/pledges.test.ts` the job's retries; `src/http/routes/campaigns.test.ts`
and `src/http/routes/pledges.test.ts` the routes, ETags, `no-store`, the page's headers, the limit
and the log; `src/mcp/tools/campaigns.test.ts` `get_campaign`; and the kit's, the page's and the
terms' own tests what backing adds to them.

## 50. Charging pledges (#98)

At its deadline a campaign that reached its goal charges every saved card, and one that didn't
lets every card go. A backer whose charge fails has a week to pay through Checkout, and the
campaign is funded as soon as what it collected reaches its goal
([ADR 0031](adr/0031-pledges-charged-by-a-sweep-each-payment-kept-first.md)).

```mermaid
flowchart TD
  sweep["campaign.sweep, every 5 minutes"] -->|deadline come| goal{"Active pledges reach the goal?"}
  goal -->|no| failed["failed: every pledge released, its card taken off"]
  goal -->|yes| collecting["collecting, for a week"]
  collecting -->|pledge.charge, a job each| charging["charging: the payment kept, then confirmed"]
  charging --> paid["paid"]
  charging --> unpaid["payment_failed: a new link emailed"]
  unpaid -->|POST …/pledges/pay, then Checkout| paid
  paid -->|what was paid reaches the goal| funded["funded"]
  sweep -->|the week over| week{"Collected the goal?"}
  week -->|yes| kept["funded: unpaid pledges dropped"]
  week -->|no| refunded["failed: unpaid pledges dropped, paid ones refunded less Stripe's fee"]
  owner["An owner, before the deadline"] -->|POST …/campaign/cancel| cancelled["cancelled: every pledge released"]
```

### At the deadline

- **Found by a sweep.** `campaign.sweep` runs every five minutes, once a run: the next run
  replaces one that failed. It closes up to 20 live campaigns whose deadline has come and settles
  up to 20 whose week to pay is over, each on its own, so one that can't be yet is logged and left
  for the next run. Then it starts again the job of every pledge whose charge or refund isn't
  finished, at most once an hour each (keyed by the hour, such as
  `pledge.charge:<id>:2027-01-09T18`), so a job that gave up, as when Stripe was down for long,
  runs again.
- **Every card saved in time counts.** Closing first expires the Checkout of each pledge still
  pending and reads it back (§49), so a card saved by the deadline counts even before Stripe's
  webhook arrives. While one hasn't ended in Stripe, the campaign stays live until the next run.
- **Under the goal, nothing is charged.** In a unit that locks the campaign: if its active pledges
  add up to less than its goal, it has `failed`, and each active pledge is `released`: its card is
  queued to be taken off (`pledge.release-card`, §49), and its backer emailed `pledge-ended`,
  which says nothing was charged. Otherwise the campaign is `collecting` until a week after the
  deadline (`collectUntil`), and each active pledge is queued to be charged.

### Charging once

- **Kept, then confirmed.** `pledge.charge` (5 attempts, a minute apart and doubling) makes the
  pledge's payment with its saved card, unconfirmed, in the campaign's currency, tagged as the
  ledger reads it (§47: the project, kind `pledge`, the campaign's source, the pledge and its ref
  code), with the key `pledge:<id>:payment`. A unit that locks the pledge keeps the payment on it,
  now `charging`, or takes the one another run kept. Only then is it confirmed off session, with
  the key `pledge:<id>:confirm`. A payment charges at most once and a pledge keeps one, so however
  often the job runs, alongside itself too, the backer is charged once.
- **How it ended.** In a unit that locks the campaign, then the pledge: a charge that succeeded
  makes the pledge `paid`, its backer emailed `pledge-paid`, and its card taken off, as nothing
  will charge it again. One declined, or whose bank wants the backer there, makes it
  `payment_failed`, keeping Stripe's code alone (`chargeFailure`, such as `card_declined` or
  `authentication_required`), never anything about the card. One waiting on its bank stays
  `charging` until Stripe says how it ended.
- **Stripe's word.** Troupe's own endpoint (§46) takes `payment_intent.succeeded` and
  `payment_intent.payment_failed`. The `collection.payments` handler reads the payment back from
  Stripe and applies it to the pledge charging with it. An event twice, late, or for a payment that is
  no pledge's changes nothing.
- **Funded.** As soon as paid pledges add up to the goal, the campaign is `funded`, in the unit
  that made the last of them paid. Troupe holds the money until the project ships (#40).

### A week to pay

- **A new link.** A backer whose charge failed is emailed `pledge-payment-failed`: what they
  pledged, that it still counts if they pay by the end of the week, and a new link. Its token
  replaces the old one, whose link is then 404 `pledge_not_found`.
- **Paying through Checkout.** `POST /api/v1/public/pledges/pay` takes the token in the body and
  answers 200 with a `checkoutUrl` and `no-store`: a Checkout in payment mode for the pledge's
  amount, on the backer's customer, its payment tagged as a charge's is. It lasts a day, or until
  the week ends if that comes first, and opens only while an hour of the week is left (409
  `payment_window_closed`). Each request counts an attempt and expires the Checkout before it,
  so only the newest takes payment (key `pledge:<id>:pay:<attempt>`). A pledge paid meanwhile is
  409 `pledge_paid`, a request overtaken by a newer one 409 `pledge_changed`, and any other pledge
  not waiting to be paid 409 `pledge_not_payable`. Stripe sends the backer back to `/pledges`, and
  no URL Stripe keeps carries the token. Each request counts toward the address's pledge limit
  (§49).
- **Paid through Checkout.** The `collection.checkouts` handler reads a payment-mode
  `checkout.session.completed` back from Stripe, and a paid one makes the pledge paid, as a charge
  that succeeded does.
- **What the backer sees.** Their preview (§49) adds the campaign's status, `chargeFailure`,
  `payableUntil` and `paidAt`.

### When the week is over

- **Settled.** The sweep settles a campaign once its week to pay is over. A Checkout still open
  to pay is expired, and one paid counts; a pledge never charged, as when Stripe was down, is
  charged now; and while a charge still waits on its bank, the next run tries again. Then, in one
  unit: each pledge still unpaid is `dropped`, its card taken off and its backer emailed; a
  campaign that collected its goal is `funded`, and one that didn't has `failed`, each of its paid
  pledges queued to be refunded.
- **Refunds keep Stripe's fee.** `pledge.refund` (5 attempts, as charges) gives back what the
  backer paid, less the share of it Stripe kept as its fee (fee × amount ÷ gross, to the cent,
  since Stripe can settle in another currency), less anything already given back: Troupe never
  pays Stripe's fees. It waits until the ledger has the payment's fee (§47), and its key names the
  amount, so the backer is refunded once. They are emailed `pledge-refunded`: what comes back,
  and what Stripe kept. A disputed payment is left to the backer's bank, and the sweep logs a
  warning each hour while it stays paid.

### Cancelling

- **Before the deadline.** `POST /api/v1/projects/{projectId}/campaign/cancel`, by an owner in the
  web app, as of the version in `If-Match`, cancels a live campaign (409 `campaign_not_live` once
  its deadline has come). Every active pledge is released as at a failed deadline, and a pending
  pledge whose card is saved afterwards is released when Stripe says so. A campaign that
  collected is cancelled only with its project, which refunds its backers (§51).

### Who sees what

- **Totals.** A campaign's backers and what they pledged count its standing pledges: active,
  charging, paid, and waiting to be paid. `collectedCents` counts the paid ones. The campaign's
  view, and `get_campaign` (§49), add `collectedCents`, `collectUntil`, `endedAt`, `endedBy` and
  `settledAt`. The project page (§37) keeps showing the campaign after its deadline, with its
  status and what it collected.
- **Members.** `campaign.funded`, `campaign.failed` and `campaign.cancelled` each become a
  `campaign_ended` notification (§27) for everyone working in the project, not those still
  joining, emailed as `campaign-ended`. The owner who cancelled isn't told, and the others see who
  did.
- **Backers.** Every email to a backer is a public-form email (§11), and none says anything about
  the card.

| Endpoint                                            | Who     | Does                                           |
| --------------------------------------------------- | ------- | ---------------------------------------------- |
| `POST /api/v1/projects/{projectId}/campaign/cancel` | owners  | Cancels the live campaign, as of `If-Match`    |
| `POST /api/v1/public/pledges/pay`                   | backers | `{ token }`: 200 `{ checkoutUrl }`, `no-store` |

Events, to members, recorded by Troupe on the creator's behalf (`via: system`):
`campaign.funded` with what it collected; `campaign.failed` with its reason, `goal_not_reached` at
the deadline or `not_collected` at the week's end; and `pledge.paid`, `pledge.payment_failed`,
`pledge.released`, `pledge.dropped` and `pledge.refunded`, each with the amount, the reward and the
ref code, never the backer, and with its reason or what went back. `campaign.cancelled` is the
owner's.

Migration `0046_pledge_charges` adds `collect_until`, `ended_at`, `ended_by` and `settled_at` to
`campaigns`, and to `pledges` the payment (unique), when it was paid, the failure's code, the
Checkout to pay (unique) and when it ends, the attempts, the refund and its amount, and when the
pledge ended. Checks tie each status to its fields, Stripe's ids must look like theirs, and
`campaign_ended` joins both notification type checks. Whoever cancelled is a person, so
`ended_by` doesn't cascade (§63).

Tests: `src/domain/collection.test.ts` closing, funding, settling and cancelling at their edges,
the week to pay, the refund's amount and each change of a pledge; `src/infra/stripe.test.ts` and
`src/infra/stripe.docker.test.ts` the payment, confirming it off session and each way it ends,
the Checkout to pay, expiring it and the refund, through a recording client and against
stripe-mock; `test/persistence/campaigns.*` due campaigns, unfinished pledges and Postgres's
checks; `src/services/collection.test.ts` a campaign under and over its goal, a double charge,
cards saved late, Stripe down at the deadline, declines and paying through Checkout, charges
waiting on the bank, the week's end, refunds once the ledger has the fee, disputes, cancelling,
the members' notifications and Stripe's events; `test/collection.pg.test.ts` a pledge charged once
when its job runs twice at once, in Postgres; `src/jobs/collection.test.ts` the sweep's schedule
and the jobs' retries; `src/http/routes/campaigns.test.ts` and `src/http/routes/pledges.test.ts`
cancelling as of a version, and paying through the new link only; and the emails', the
notifications' and the page's own tests what charging adds to them.

## 51. Cancelling a funded project (#99)

A project whose campaign collected is cancelled only when everyone who works in it agrees, by
hand, or by Troupe when it hasn't shipped 90 days after its release date. Either way every backer
and every buyer gets back what they paid, less the fee Stripe kept, and the project becomes
read-only ([ADR 0032](adr/0032-funded-projects-cancelled-by-everyone-or-the-90-day-rule.md),
[ADR 0044](adr/0044-selling-any-time-the-page-is-open-refunded-on-cancel.md)).

```mermaid
flowchart TD
  owner["An owner, in the web app"] -->|POST …/cancel-request| open["open, with the owner's approval"]
  open -->|POST …/approve, by each owner and member| open
  open -->|the last approval| cancelled["project cancelled: its campaign too, its page closed"]
  open -->|POST …/decline, by any of them| declined["declined"]
  open -->|POST …/withdraw, by the owner who asked| withdrawn["withdrawn"]
  open -->|someone joins or leaves the work, or the project ends| lapsed["lapsed"]
  rule["project.ship-by-sweep, hourly"] -->|30 and 7 days before it has to ship| warned["everyone warned"]
  rule -->|the day it said| cancelled
  cancelled --> sweep["campaign.sweep settles the campaign as cancelled"]
  sweep --> refunds["paid pledges refunded, less Stripe's fee; the others let go"]
  cancelled --> sales["sales.refund gives every sale back, less Stripe's fee (§57)"]
```

### Asking, by hand

- **An owner asks, with a reason.** `POST /api/v1/projects/{projectId}/cancel-request` with
  `{ reason }` (1 to 2,000 characters, trimmed; 422 `cancel_request_invalid`) answers 201 with a
  request open, the owner's own approval first. Only an active project whose campaign is
  `collecting` or `funded` takes one (409 `campaign_not_collected`: an owner cancels a live
  campaign on its own, §50), one at a time (409 `cancel_request_open`), and none once Troupe paid
  anyone from the project (409 `paid_out`, #40): by then backers' money is spent.
- **Everyone who works in it decides.** A request asks the project's owners and members, not
  those still joining (§39). `GET …/cancel-request` shows them the newest request, with `awaiting`:
  who works in the project and hasn't approved yet. `POST …/approve` and `POST …/decline` take
  `{ requestId }`; approving twice changes nothing. One decline ends a request, even from someone
  who approved it. The owner who asked withdraws it instead (`POST …/withdraw`; declining it is 409
  `own_request`), and nobody else can (403 `not_allowed`). A request that ended is 409
  `cancel_request_closed`, and asking again starts over.
- **The team as it is.** A request lapses, saying why (`lapseReason`), when someone joins the work
  through new terms (`member_joined`), someone who works in it leaves (`member_left`), the project
  is completed (`project_completed`), or the 90-day rule cancels it (`project_cancelled`). Someone
  still joining who leaves changes nothing.
- **By hand only.** No Claude Code reads or decides on a request: no MCP tool offers it, an agent
  token is 401 `agent_token_not_accepted` on these routes as on every REST route (§28), and the
  service refuses any agent with 403 `agent_not_allowed`.

### Cancelled

- **In one unit.** The last approval locks the project, then the request, then the campaign, and
  checks again that the campaign collected and that nobody was paid out. Then the project is
  `cancelled` (`cancelledAt`) and its page closed; the campaign is `cancelled`, `endedBy` the
  member whose approval was the last, and unsettled again (`settledAt` null); an open terms
  proposal is cancelled (`terms.cancelled`, reason `project_cancelled`), and so is every shared
  cost not yet released (`cost.cancelled`, §52); the refund of its sales is queued
  (`sales.refund`, §57); and the request is `approved`, `decidedBy` that member. Two last
  approvals at once take turns on the project's lock, so the project is cancelled once. Nothing in
  the unit calls Stripe.
- **Read-only.** A cancelled project still reads, to everyone who worked in it and in its ledger,
  and changes no more: its details, its terms, its tasks, completing it and asking again are 409
  `project_cancelled`. Its page is 404, as a closed page is (§37).

### Refunding every backer

- **The sweep settles it.** `campaign.sweep` (§50) settles a cancelled campaign on its next run,
  within five minutes, whatever it settled as before. A payment not yet confirmed is cancelled in
  Stripe (key `pledge:<id>:cancel`) and its pledge released; one Stripe charged meanwhile is
  refunded once paid. Active pledges are released and their cards taken off, pledges waiting to
  be paid are dropped, and every paid pledge is queued for `pledge.refund`. A charge waiting on its
  bank holds the settling back until Stripe says how it ended.
- **Less Stripe's fee.** Each refund gives back what the backer paid, less the share of it Stripe
  kept (§50): Troupe never pays Stripe's fees. Its key names its amount, so a backer is refunded
  once, however often the job, the sweep or the refund runs. `pledge.refunded` and the
  `pledge-refunded` email say why: `cancelled` by the team, or `not_shipped` in time.
- **What's owed.** The ledger page (§47) adds `refundsOwed`: per currency, what the paid pledges of
  a failed or cancelled campaign have still to get back, and how many backers, leaving out
  disputed payments, which the backer's bank settles (§50). It is empty once every refund is made.
- **Costs stay members'.** Backers' money never repays the costs members paid (#43).

### The 90-day rule

- **Ship by.** A funded project has to ship within 90 days of its agreed release date: by
  `shipBy`, a date in the project's own time zone. A campaign launches only once the terms agree a
  release date (409 `release_date_missing`), and terms can't drop it while the campaign is live,
  collecting or funded (422, `release_date_locked`). Agreeing a later one moves `shipBy`.
- **Warned, then cancelled.** `project.ship-by-sweep` runs every hour at 17 past, so each
  project's day starts in its own time zone, once a run: the next replaces one that failed. It
  warns everyone working in an active project whose campaign is funded 30 and 7 days before
  `shipBy`, each warning once per date (`ship_by_warnings`); a sweep that starts late sends only
  the nearest. It cancels the project on `shipBy`, or a week after the last warning if that went
  out late, never sooner, as the last approval does but by Troupe (`endedBy` null), and an open
  request lapses. Completing the project before then is how a team says it shipped.

| Endpoint                                                    | Who                 | Does                                |
| ----------------------------------------------------------- | ------------------- | ----------------------------------- |
| `GET /api/v1/projects/{projectId}/cancel-request`           | owners, members     | The newest request, with `awaiting` |
| `POST /api/v1/projects/{projectId}/cancel-request`          | owners              | `{ reason }`: 201, a request open   |
| `POST /api/v1/projects/{projectId}/cancel-request/approve`  | owners, members     | `{ requestId }`: approves           |
| `POST /api/v1/projects/{projectId}/cancel-request/decline`  | owners, members     | `{ requestId }`: ends it            |
| `POST /api/v1/projects/{projectId}/cancel-request/withdraw` | the owner who asked | `{ requestId }`: ends it            |

Events: `project.cancel_requested`, `project.cancel_approved`, `project.cancel_declined`,
`project.cancel_withdrawn` and `project.cancel_lapsed` to members, each with the request, and why
it lapsed; `project.cancelled` to everyone, with the campaign, the request (null for the rule),
`by` (`members` or `ship_by_rule`) and `shipBy`; and `project.ship_by_warned` to members, by
Troupe on the creator's behalf (`via: system`), with the release date, `shipBy`, `cancelOn` and how
many days before. They become the `cancel_requested`, `project_cancelled` and `ship_by_warning`
notifications (§27), emailed as `cancel-requested`, `project-cancelled` and `ship-by-warning`.

Migration `0047_cancel_requests` adds `cancel_requests` (one open per project), `cancel_approvals`
(one per person and request, never taken back) and `ship_by_warnings` (one per project, date and
warning), each going with its project, and `projects.cancelled_at`. Checks tie a request's status
to who ended it, when and why, and let a campaign end `cancelled` after collecting, by its last
approver or by no one, and settle as such. Whoever asks, decides or approves is a person, so those
keys don't cascade (§63).

Tests: `src/domain/cancel-requests.test.ts` the reason, approvals, every ending and the 90-day
rule's dates; `src/domain/collection.test.ts` cancelling a campaign that collected, settling it
again and the refunds owed; `test/persistence/cancel-requests.*` and `test/persistence/campaigns.*`
requests, approvals, warnings, the projects the rule sweeps and the refunds owed, on memory and
Postgres, with Postgres's checks and cascades; `src/services/cancel-requests.test.ts` unanimity, a
decline, withdrawing, lapses, refunds made once while Stripe is down, payments still charging,
each refusal, Claude Code, the project read-only, and the rule's warnings, dates, late sweeps and
time zones; `test/cancel-requests.pg.test.ts` two last approvals at once, in Postgres;
`src/infra/stripe.test.ts` and `src/infra/stripe.docker.test.ts` cancelling a payment;
`src/http/routes/cancel-requests.test.ts` the routes, their refusals, an agent token and the
refunds owed; `src/jobs/cancel-requests.test.ts` the sweep's schedule; and the notifications',
emails', permissions' and route matrix's own tests what cancelling adds to them.

## 52. Shared costs (#42)

Some work costs money: a studio, gear, travel. Whoever created the task proposes what it costs and
how everyone shares it, in the web app or through their Claude Code (#45), and the cost is approved
only once every owner and member has approved the same version, by hand
([ADR 0033](adr/0033-shared-costs-approved-by-everyone-per-version.md)).
Backers' money never pays a cost: members pay their shares (§53), and the terms say whether costs
are repaid first when the project pays out (§40, #40).

```mermaid
flowchart TD
  creator["The task's creator, in the web app"] -->|POST …/costs, approved by its proposer| open["open: version 1"]
  claude["Or their Claude Code"] -->|propose_cost_split, approved by nobody yet| open
  open -->|POST …/approve, by each owner and member| open
  open -->|POST …/counter: the next version, approved only by whoever countered| open
  open -->|the last approval of a version| approved["approved"]
  open -->|POST …/decline, by anyone but the version's proposer| declined["declined"]
  open -->|POST …/cancel, by its proposer or an owner| cancelled["cancelled"]
  approved -->|POST …/cancel| cancelled
  open -->|the team changes, or the project ends| lapsed["cancelled by Troupe, saying why"]
  approved -->|the team changes, or the project is cancelled| lapsed
```

### Proposing

- **For a task you created.** `POST /api/v1/projects/{projectId}/costs` with
  `{ taskId, purpose, totalCents, deadline, buyerId?, receiptRequired?, shares }` answers 201 with
  the cost open, version 1, approved by whoever proposed it. Only the task's creator proposes for
  it, owners included (403 `not_allowed`; an unknown task is 404 `task_not_found`), and only in an
  active project (409 `project_forming` or `project_done`). The currency is the agreement's (§40).
  Their Claude Code proposes one the same way, approved by nobody yet (below).
- **The terms.** `purpose` is one line of 1 to 200 characters. `totalCents` is from one unit of the
  currency to `COST_MAX_CENTS`, in whole cents. `deadline`, by when every share is to be paid
  (#43), is 1 to 60 days away. `buyerId`, who pays the vendor and gets the money once it is
  released (§54), works in the project: whoever proposes it when left out. `receiptRequired` is
  true when left out.
- **A share each.** The shares name every owner and member once, and nobody still joining (§39),
  who isn't part of costs. They are all amounts in cents, 0 or more, that add up to the total, or
  all basis points that add up to 10,000, which `allocate` (§4) turns into amounts that add up to
  the total to the cent. A zero share lets one member cover the whole cost. They are kept in the
  order everyone joined. Every rule broken is reported at once: 422 `cost_invalid`.
- **The most a cost is.** `COST_MAX_CENTS`, from 100 to 100,000,000, is 1,000,000 cents (10,000
  units of the currency) unless set.

### Deciding

- **Everyone approves the same version.** `POST …/costs/{costId}/approve` with `{ version }` adds
  the caller's approval; approving again changes nothing. Once everyone with a share has approved
  the version, the cost is `approved`, `decidedBy` whoever approved last. Proposing by hand
  approves, so a cost an owner working alone proposes is approved at once; one their Claude Code
  proposed waits for their approval too. Two last approvals at once take turns on the project's
  lock, then the cost's, so the cost is approved once.
- **A counter-offer starts over.** `POST …/counter` with `{ basedOnVersion, … }` changes any of the
  terms, leaving out what stays as it was, and makes the next version, approved only by whoever
  countered: everyone else approves again. A counter-offer that changes nothing is 422
  (`counter_unchanged`).
- **The version you read.** Answering a version that a counter-offer replaced meanwhile is 409
  `cost_version_superseded`, with the current version in `details`. Countering, approving or
  declining a cost that is no longer open is 409 `cost_not_open`.
- **Declining ends it.** `POST …/decline` with `{ version, reason }` ends the cost, from anyone with
  a share but the version's own proposer (409 `own_version`), who cancels instead. A reason is 1 to
  1,000 characters (422 `cost_reason_invalid`).
- **Cancelling.** `POST …/cancel` with `{ reason }` ends a cost whose money isn't released yet:
  open, approved, collecting its shares (§53), or funded. Whatever members paid for it is given
  back (§54). Whoever proposed it or an owner cancels it (403 `not_allowed`). A cost released or
  ended is 409 `cost_ended`.
- **Decided by hand only.** A member's Claude Code reads costs, proposes one and reminds whoever
  hasn't paid (below), but never counters, approves, declines or cancels one, pays a share or
  shows a receipt: no MCP tool offers these, an agent token is 401 `agent_token_not_accepted` on
  these routes as on every REST route (§28), and the service refuses any agent with 403
  `agent_not_allowed`.

### Through Claude Code (#45)

A member's own Claude Code helps price the work and collect the shares, as the member and within
their role (§28):

| Tool                  | Reads only | What it does                                                                        |
| --------------------- | ---------- | ----------------------------------------------------------------------------------- |
| `list_costs`          | yes        | The project's costs, newest first, by status, in pages: terms, shares, who approved |
| `get_cost_status`     | yes        | One cost: who has yet to approve, each share asked for and paid, where the money is |
| `propose_cost_split`  | no         | Proposes a cost for a task the member created, naming people by handle or id        |
| `remind_contributors` | no         | Reminds whoever hasn't paid their share, at most once a day each (§53)              |

- **Proposed, never approved.** `propose_cost_split` takes the task by its reference (`T-12`,
  §30) and the terms as `POST …/costs` does, in the agreement's currency. It names each share's
  person, and the buyer, by handle (with or without `@`) or user id among the project's owners and
  members; a name that matches nobody, or a share with both or neither, is 422 `cost_invalid`
  (`person_unknown`, `person_unnamed`), every one at once, before the terms are checked. The cost
  is open with no approval at all, its version by the member (`via: claude_code` on its event and
  in its history, §54): they approve it by hand like everyone else, so no Claude Code commits
  anyone's money, its own member's included. Only the task's creator's proposes for it (403
  `not_allowed`).
- **What it reads.** Purposes, reasons and receipt notes come marked untrusted (§29), and people as
  their id and handle. It sees each share's amount, status and dates, and whether a receipt has a
  file, never how anyone paid: no Checkout, card or Stripe id.
- **Policy.** `AGENT_ALLOWED_ACTIONS` gains `cost.read`, `cost.propose` (for the tasks the member
  created) and `cost.remind` (every owner and member), and never `cost.respond`, `cost.cancel` or
  `cost.receipt`. The server's instructions (§29) say what the tools are for and that people
  decide.

Tests: `src/mcp/tools/costs.test.ts` drives the tools through the official MCP client in both
eras: a split proposed by handle, approved by hand, read and reminded of, once a day; the tools
there aren't; and each refusal. `src/domain/policies.test.ts` lists every cost action an agent may
and may not take.

### When the team or the project changes

A cost asks the team as it is. When the team changes or the project ends, Troupe cancels the costs
not yet released, in the same unit as the change, by nobody (`decidedBy` null) and saying why
(`lapseReason`):

| What happens                                                    | `lapseReason`       | Costs cancelled                                               |
| --------------------------------------------------------------- | ------------------- | ------------------------------------------------------------- |
| Someone still joining becomes a member, through new terms (§39) | `member_joined`     | Every one not yet released (§53)                              |
| An owner or member leaves, or is removed                        | `member_left`       | Every one not yet released (§53)                              |
| The project is completed (§19)                                  | `project_completed` | Open only: the others are still paid (§53) and released (§54) |
| The project is cancelled, by hand or by the 90-day rule (§51)   | `project_cancelled` | Every one not yet released (§53)                              |

Troupe also cancels a cost whose deadline passes before everyone paid (`deadline_passed`), and one
whose buyer can't be paid in time (`buyer_not_ready`), giving back what was paid (§54). Someone
still joining who leaves changes nothing. Deleting a task keeps its costs, without the task
(`taskId` null).

| Endpoint                                                   | Who                  | Does                                       |
| ---------------------------------------------------------- | -------------------- | ------------------------------------------ |
| `GET /api/v1/projects/{projectId}/costs`                   | owners, members      | Newest first, a page at a time; `?status=` |
| `GET /api/v1/projects/{projectId}/costs/{costId}`          | owners, members      | One cost                                   |
| `POST /api/v1/projects/{projectId}/costs`                  | the task's creator   | 201, a cost open                           |
| `POST /api/v1/projects/{projectId}/costs/{costId}/counter` | owners, members      | `{ basedOnVersion, … }`: the next version  |
| `POST /api/v1/projects/{projectId}/costs/{costId}/approve` | owners, members      | `{ version }`: approves                    |
| `POST /api/v1/projects/{projectId}/costs/{costId}/decline` | owners, members      | `{ version, reason }`: ends it             |
| `POST /api/v1/projects/{projectId}/costs/{costId}/cancel`  | its proposer, owners | `{ reason }`: ends it                      |

Each answers with the cost and `awaiting`: who has a share and hasn't approved its version yet, in
the order they joined. The policy (§15) adds `cost.read` (owners and members, still in a done
project), `cost.propose` (owners and members, `own`: for the tasks they created), `cost.respond`
(owners and members: countering, approving and declining), `cost.cancel` (owners, and members
`own`: the costs they proposed) and `cost.remind` (owners and members, #45).

Events, to members, each with the cost and its version: `cost.proposed` (with the task, total and
currency), `cost.countered` (with the version it answered and the total), `cost.member_approved`
(with who), `cost.approved` (with the total, currency and buyer), `cost.declined` and
`cost.cancelled` (with `lapseReason`, null when a person cancelled it). They reach the activity feed
(§20) and realtime (§25); none is a notification yet.

Migration `0048_shared_costs` adds `costs`, `cost_shares` (one per person and cost, in order) and
`cost_approvals` (one per person, cost and version: a counter-offer's version starts with no
approvals but its proposer's, and the earlier versions' stay as the record of who approved what).
Each goes with its project or cost, and a cost outlives its task (`task_id` set null, through
`costs_task_idx`). Checks tie a cost's status to who ended it, when and why, keep its purpose,
total, currency, version and reason in bounds, and refuse a negative share. Whoever proposes,
buys, approves or decides is a person, so those keys don't cascade (§63).

Tests: `src/domain/costs.test.ts` the terms and shares, counter-offers, approvals, declining,
cancelling and lapses; `test/persistence/costs.*` costs, shares in order, approvals per version,
paging and the costs not yet released, on memory and Postgres, with Postgres's checks and
cascades; `src/services/costs.test.ts` proposing, countering, unanimity, two approvals at once,
declining, cancelling, reading, every refusal, Claude Code and each lapse;
`src/services/cancel-requests.test.ts` a cancelled project's costs; `test/costs.pg.test.ts` two
last approvals at once, and an approval racing a counter-offer, in Postgres;
`src/http/routes/costs.test.ts` the routes, their refusals and an agent token; and the
configuration's, permissions' and route matrix's own tests what costs add to them.

## 53. Collecting shares (#43)

Once everyone approves a cost (§52), Troupe asks each member for their share, and each pays it on
Stripe's Checkout page. The money waits in Troupe's own Stripe account until the cost's rules
release it to whoever buys it, or give it back (§54). It is the members' own money: backers' money
never pays a cost
([ADR 0034](adr/0034-shares-paid-through-checkout-held-until-released.md)).

```mermaid
flowchart TD
  approved["cost approved (§52)"] -->|cost.fund, or the sweep 10 minutes later| ask{"does anyone but the buyer owe a share?"}
  ask -->|no| funded["funded"]
  ask -->|yes| funding["funding: a contribution requested of each"]
  member["The member, in the web app"] -->|POST /api/v1/me/contributions/…/checkout| checkout["a Checkout, on Stripe's page"]
  checkout -->|checkout.session.completed, paid, or async_payment_succeeded| paid["contribution paid"]
  paid -->|the last share paid| funded
  paid --> settle["contribution.settle: the payment and Stripe's fee into the ledger"]
  sweep["contribution.sweep, hourly"] -->|once a project day, until the deadline| reminded["each unpaid member reminded"]
  funding -->|the cost is cancelled, by hand or by Troupe| cancelled["requested contributions cancelled, their Checkouts expired"]
```

### Asking

- **Once everyone approves.** The approval that makes a cost `approved` enqueues `cost.fund` in
  the same unit, keyed by the cost. The job locks the project, then the cost, and, while the cost
  is still `approved`, asks for a contribution of each share above zero, except the buyer's: the
  buyer pays their own share to the vendor. The cost becomes `funding` (`cost.funding`, with how
  many were asked), and each member asked hears of it (`contribution.requested`): what for, how
  much, and by which day, the deadline as the project's own date. With nobody else owing anything,
  the cost is `funded` at once.
- **If the job never runs.** The hourly sweep asks for the shares of any cost still `approved` 10
  minutes after its approval.
- **One per person and cost.** Contributions name people, as shares do (ADR 0033).

### Paying

- **Your own pay link.** `POST /api/v1/me/contributions/{contributionId}/checkout` answers
  `{ url, expiresAt }` with `Cache-Control: no-store`: Troupe hands the Checkout's page out and
  never stores or logs it. Someone else's share, or an unknown one, is 404
  `contribution_not_found`. Claude Code can't pay: the service refuses any agent with 403
  `agent_not_allowed`, and an agent token is 401 `agent_token_not_accepted` (§28).
- **One Checkout at a time.** A Checkout still open with more than 30 minutes left is read afresh
  from Stripe and handed out again. Otherwise Troupe expires the one before and opens the next, so
  only one takes payment. Each is an attempt the share counts under its lock (`payAttempts`) and
  names in its idempotency key, `contribution:<id>:pay:<attempt>`, so two requests at once open
  one Checkout, and the other is 409 `contribution_changed`.
- **The Checkout.** Payment mode, on Troupe's own account: `Share of <purpose>`, the share's
  amount in the cost's currency, and no Stripe customer, so Stripe asks for an email. The Checkout
  and its payment carry `troupe_contribution_id` and `troupe_cost_id`, and the payment the transfer
  group `cost_<id>`, for the release to pay the buyer from (§54). It lasts 24 hours and never past the cost's
  deadline, but at least 31 minutes, a minute over the least Stripe allows. Stripe sends the
  member back to the cost they chipped in for, `/projects/{projectId}/costs/{costId}?paid=1` on
  the first `WEB_ORIGIN`, or without `?paid=1` when they go back (#151): the web app opens its
  task there.
- **What can't be paid.** A paid share is 409 `contribution_paid`, and one whose Checkout
  completed while Stripe confirms the payment is 409 `contribution_processing`. A share no longer
  asked for, or whose cost isn't `funding`, is 409 `contribution_closed`; one past the cost's
  deadline, 409 `cost_deadline_passed`. Without `STRIPE_SECRET_KEY`, 409 `stripe_off`.
- **Paid when Stripe says so.** Only Stripe's webhook (§46) pays a share: a payment-mode
  `checkout.session.completed` that is paid, or `checkout.session.async_payment_succeeded`, from
  Troupe's own endpoint. Troupe reads the Checkout afresh, then locks the project, the cost and
  the share: the share is `paid` (`contribution.paid`), and the last share paid makes the cost
  `funded`, with `fundedAt` (`cost.funded`). Two last payments at once take turns on the
  project's lock, so the cost is funded once. Landing on `?paid=1` proves nothing.
- **Into the ledger.** Each payment enqueues `contribution.settle`, keyed by the payment. Once
  Stripe has settled the charge, the job records the payment and Stripe's fee in the ledger (§47)
  as the member's `cost_contribution`, outside any income, and keeps the charge and the fee on the
  share. Until then it fails, to run again. A share's payment carries no project tag, so the
  ledger's own handlers and the reconciliation, which follow income, leave it alone.
- **A payment the share didn't need.** A second payment of a share, or one made after it was no
  longer asked for, is refunded by the same job, once, less the fee Stripe kept, as backers' are
  (§51): its key names the payment and the amount. A disputed payment is left to the dispute.

### Reminders

The hourly `contribution.sweep` reminds each member whose share is still asked for, once a day in
the project's time zone, from the day after Troupe asked until the deadline
(`contribution.reminded`). It checks again under the cost's lock, then the share's, and the share
keeps the day of its last reminder (`remindedOn`), so a member hears once a day however often the
sweep runs. Asking and reminding are notifications (§27), `contribution_requested` and
`contribution_reminder`, in the app and by email, linking to `/contributions`, and naming nobody
as the one who asked. The activity feed (§20) leaves them out, and lists the cost asking for its
shares and each share paid.

A member reminds them too (#45), through their Claude Code (`remind_contributors`, §52):
`CostService.remind` reminds, as the member, each owner and member whose share of a cost
collecting its shares is still asked for, but never the member themself, and the buyer owes no
share. It keeps to the same limit, under the same locks: nobody Troupe asked today
(`asked_today`), nobody reminded today by anyone, the sweep included (`reminded_today`), and nobody
once the deadline has passed (`deadline_passed`). It answers whom it reminded, and whom it skipped
and why. A cost not collecting its shares is 409 `cost_not_collecting`, with its status. Such a
reminder names who sent it: the notification shows the member, and the email opens with "Ada's
Claude Code sent you a reminder" (or "Ada sent you a reminder", for a person in the web app, whose
button can come with the web app: no REST route offers it yet).

### When a cost ends

Cancelling a cost, by hand or by Troupe (§52), now also ends any cost still collecting
(`funding`) or `funded`: in the same unit, each share still asked for is `cancelled`, with
`cancelledAt`, and a job (`contribution.expire-checkout`) expires its Checkout after the unit. A
Checkout paid meanwhile is refunded by the settle job, as a payment the share didn't need. Paid
shares are given back (§54). Completing the project keeps the costs collecting their shares.

| Endpoint                                                  | Who                | Does                                                        |
| --------------------------------------------------------- | ------------------ | ----------------------------------------------------------- |
| `GET /api/v1/me/contributions`                            | signed in          | Your own shares, newest first, a page at a time; `?status=` |
| `POST /api/v1/me/contributions/{contributionId}/checkout` | the share's member | `{ url, expiresAt }`: a Checkout to pay it                  |

Each share listed shows its project's title, the cost's purpose, deadline, buyer and status, the
amount and currency, its status (`requested`, `paid`, `refunded` (§54), or `cancelled`) and
when it was paid or cancelled. A cost's detail (`GET …/costs/{costId}`, §52) now lists its
contributions: whose, how much, whether paid and when. Neither shows how anyone paid.

Events: `cost.funding` and `cost.funded` (with the total, currency and buyer) to members;
`contribution.requested` and `contribution.reminded` (with the cost, the share, its purpose,
amount, currency, deadline and day to pay by) to the member asked; and `contribution.paid` (with
the cost, the member and the amount) to members.

| Job                            | When                                  | Tries                              |
| ------------------------------ | ------------------------------------- | ---------------------------------- |
| `cost.fund`                    | A cost is approved                    | 5, from 30 seconds apart, doubling |
| `contribution.settle`          | A share's payment is recorded         | 10, from a minute apart, doubling  |
| `contribution.expire-checkout` | A share is no longer asked for        | 5, from a minute apart, doubling   |
| `contribution.sweep`           | Every hour, at 41 past (`41 * * * *`) | Once: the next run takes over      |

Migration `0049_cost_contributions` adds `cost_contributions`: one per person and cost, each
Checkout and payment one share's. A contribution goes with its cost and its project, through
indexes leading with each, and its person doesn't cascade (§63). Checks keep its status, amount
(above zero), currency and attempts in bounds, a Checkout with its expiry, a paid or refunded
share with its payment and when, a cancelled one with when, and Stripe's fee with the charge it
was read from. `costs` gains `funded_at`, set when a cost is `funded` and kept if it's cancelled
later, and its status check takes `funding` and `funded`. Both notification type checks take the
two new types.

Tests: `src/domain/contributions.test.ts` asking, paying, the Checkout's life and reminders' days;
`src/domain/costs.test.ts` funding; `test/persistence/contributions.*` contributions, one per
person and cost, in the order asked, each member's own, paged and by status, and those still asked
for, on memory and Postgres, with Postgres's checks and cascades;
`src/services/contributions.test.ts` asking, Checkouts reused and replaced, paying once,
settling, refunds, a cost ending, reminders by the project's day, a member's and their Claude
Code's sharing the sweep's limit and naming who sent them (#45), listing and every refusal;
`test/contributions.pg.test.ts` the last two shares paid at once, and one payment told twice, in
Postgres; `src/http/routes/contributions.test.ts` the routes; `src/jobs/contributions.test.ts` the
jobs; and the notifications', emails', activity's, container's, worker's and route matrix's own
tests what shares add to them.

## 54. Releasing or refunding costs (#44)

Once everyone has paid their share of a cost (§53), Troupe sends the money to whoever buys it, and
they show what they spent. A cost that ends before that gives everyone back what they paid. No
person and no Claude Code moves the money: Troupe's jobs do, by the cost's rules, and every change
goes in the cost's history
([ADR 0035](adr/0035-cost-money-released-per-share-or-refunded-less-fees.md)).

```mermaid
flowchart TD
  funded["funded: every share paid (§53)"] -->|cost.release| ready{"can the buyer's payout account receive money?"}
  ready -->|yes| released["released: each share's money, less Stripe's fee, sent to the buyer"]
  ready -->|not yet| held["held, and the buyer told once"]
  held -->|their account can receive money| released
  held -->|still not a week after funding, or by the deadline if later| cancelled
  released -->|POST …/receipt, by the buyer| completed["completed"]
  released -->|no receipt two weeks on| overdue["everyone in the project told, once"]
  unfunded["open, approved or funding"] -->|its deadline passes| cancelled["cancelled"]
  ended["cancelled by hand, or as the team or project changes (§52)"] --> cancelled
  cancelled -->|anyone paid| refunding["refunding: each share paid given back, less Stripe's fee"]
  refunding -->|every share given back| refunded["refunded"]
```

### Releasing

- **Once the last share is paid.** The unit that funds a cost enqueues `cost.release`, keyed by
  the cost. While the cost is `funded`, the job checks that the buyer can be paid (below), waits
  for Stripe to settle each share's payment (§53's settle job runs first: until then the release
  fails, to run again), then marks the cost `released`, with `releasedAt`, under the project's
  lock and the cost's (`cost.released`, with how many shares). From then on it can't be
  cancelled (409 `cost_ended`).
- **Each share from its own payment.** After that unit, for each paid share not yet sent, Troupe
  transfers to the buyer's payout account (§48) what Stripe holds of that payment: what the member
  paid less Stripe's fee, in the currency Stripe settled it in. The transfer draws on the share's
  own charge (`source_transaction`), so Stripe never sends money it doesn't hold yet. It carries
  the cost's transfer group, `cost_<id>`, and `troupe_contribution_id` and `troupe_cost_id`. Each
  is a `cost_release` entry in the ledger (§47), negative, for the buyer, and the share keeps the
  transfer and `releasedAt`.
- **Never twice.** A share's transfer has the idempotency key `contribution:<id>:release`. Stripe
  forgets keys after a day, so the job first lists the cost's transfers by its group, and makes
  none a share has already. A transfer that fails fails the job, to run again, and the hourly
  sweep starts it again for any released cost with money still to send.
- **A buyer who paid it all.** A cost nobody else owed anything for is released at once, with no
  transfer: the buyer pays the vendor themselves.
- **A disputed payment.** Of a payment disputed before its transfer, Stripe holds nothing to send:
  the share counts as released, with no transfer, and the bank decides.

### Held for the buyer

- **A payout account first.** While the buyer's payout account can't receive money (§48), the
  money stays in Troupe's balance, held for them. The cost keeps `releaseHeldAt`, and the buyer
  hears once (`cost.release_held`, the notification `cost_release_held`, in the app and by email):
  what members paid, and the day it's held until, in the project's time zone.
- **Sent once they can.** An account that becomes `enabled` (`payout_account.updated`) starts the
  release of every funded cost its person buys, keyed by the cost and the change.
- **Until when.** A week after the cost was funded (`RELEASE_HOLD_MS`), or its deadline if that is
  later. After that, the next try cancels the cost (`buyer_not_ready`) and gives back what was
  paid. The hourly sweep tries each funded cost again, so a hold ends on time without an event.

### Refunds

- **A cost that ends before its release.** Cancelling a cost, by hand or by Troupe (§52), now
  covers `funded` costs too. A cost with shares paid becomes `refunding` in the same unit, and each
  paid share gets a `contribution.refund` job after it, keyed by the share. Shares still asked for
  are cancelled as before (§53). A cost nobody paid for stays `cancelled`.
- **The deadline.** The hourly sweep cancels each cost still `open`, `approved` or `funding` once
  its deadline passes (`deadline_passed`), giving back what was paid.
- **What goes back.** What the member paid, less the part of Stripe's fee it bore, less anything
  given back already, as backers get (§51): Troupe never pays Stripe's fees. The refund's key
  names its amount, `contribution:<id>:refund:<amount>`. A disputed payment is left to the bank:
  the share is refunded with nothing sent. Once Stripe settles the refund, its entries go in the
  ledger, the share is `refunded` (`contribution.refunded`, with the amount), and the last share
  makes the cost `refunded`, with `refundedAt` (`cost.refunded`).
- **Until it goes.** A refund Stripe hasn't settled fails the job, to run again, and the hourly
  sweep starts again the refund of each share still paid of a cost refunding.

### Receipts

- **The buyer shows what they spent.** `POST /api/v1/projects/{projectId}/costs/{costId}/receipt`
  with `{ spentCents, assetId?, note? }` completes the cost (`cost.completed`). Only its buyer
  (403 `not_allowed`), once the money is released (409 `cost_not_released` before, and once a
  receipt is shown), still in a done or cancelled project, as a receipt can come after.
- **The receipt.** `spentCents` is in whole cents, from 0 to `COST_MAX_CENTS`: more or less than
  the cost, if it was. `assetId` is one of the project's own files or links, ready (404
  `asset_not_found`), needed unless the cost was proposed with `receiptRequired: false`. A note is
  1 to 1,000 characters. Every rule broken is reported at once: 422 `cost_receipt_invalid`.
  Deleting the file later keeps the receipt, without it.
- **Two weeks on.** A buyer who hasn't shown a receipt two weeks after the release
  (`RECEIPT_DUE_MS`) leaves the hourly sweep to tell everyone in the project, once
  (`cost.receipt_overdue`, the notification `cost_receipt_overdue`, in the app and by email). The
  cost keeps `receiptRemindedAt`.

### History

Each change to a cost goes in its history, in the unit that makes it: what it was and became, its
version, and who made it, from the web or Claude Code, or which rule did. The rules are
`shares_asked`, `nothing_owed`, `all_paid`, `release_held`, `released`, `receipt_overdue`,
`refunds_started`, `all_refunded` and each lapse reason. Some changes keep details, such as the
total proposed, how many shares were released, or what was spent. A cost proposed before
migration `0050` has history from then.

| Endpoint                                                   | Who             | Does                                         |
| ---------------------------------------------------------- | --------------- | -------------------------------------------- |
| `POST /api/v1/projects/{projectId}/costs/{costId}/receipt` | its buyer       | `{ spentCents, assetId?, note? }`: completes |
| `GET /api/v1/projects/{projectId}/costs/{costId}/history`  | owners, members | `{ items }`: its changes, oldest first       |

A cost now shows `releaseHeldAt`, `releasedAt`, its `receipt` (`assetId`, `spentCents`, `note` and
`at`), `receiptRemindedAt` and `refundedAt`, and each of its contributions when it was released or
refunded. The policy (§15) adds `cost.receipt` (owners and members, `own`: the costs they buy, still
in a done project). Neither route takes an agent token (401 `agent_token_not_accepted`, §28), and
the service refuses a receipt from any agent with 403 `agent_not_allowed`.

Events, to members, each with the cost and its version: `cost.release_held` (with the buyer,
purpose, amount, currency and the day it's held until), `cost.released` (with the buyer and how
many shares), `cost.completed` (with what was spent, the currency and the file),
`cost.receipt_overdue` (with the purpose and the buyer), `cost.refunded`, and
`contribution.refunded` (with the member, what went back and the currency). `cost.cancelled` now
says whether the cost is `cancelled` or `refunding` (`status`). All of them reach the activity
feed (§20).

| Job                   | When                                                        | Tries                             |
| --------------------- | ----------------------------------------------------------- | --------------------------------- |
| `cost.release`        | A cost is funded, or its buyer's account can receive money  | 10, from a minute apart, doubling |
| `contribution.refund` | A cost with shares paid is cancelled                        | 10, from a minute apart, doubling |
| `cost.sweep`          | Every hour, at 53 past (`53 * * * *`): restarts both, above | Once: the next run takes over     |

The `cost-releases` consumer starts releases on `payout_account.updated`. The sweep starts a
release or refund again at most once an hour each, and never calls Stripe itself.

Migration `0050_cost_releases` adds `cost_changes`, which goes with its cost, through
`cost_changes_cost_idx`, and whose person doesn't cascade (§63). Its checks keep each change by a
person or by a rule, never both, and its statuses, rule and version in bounds. `costs` gains
`release_held_at`, `released_at`, the receipt (`receipt_asset_id`, `spent_cents`, `receipt_note`
and `completed_at`), `receipt_reminded_at` and `refunded_at`, and `costs_status_idx` for the
sweeps. Deleting a receipt's file sets `receipt_asset_id` null, through `costs_receipt_asset_idx`.
Checks keep a cost released only once funded, held only once funded, completed with what was
spent, and refunded saying when. `cost_contributions` gains `transfer_id`, `released_at`,
`refund_id` and `refunded_at`, each transfer and refund one share's. Checks release only a paid
share whose charge is settled, and keep a refunded share with when. The partial
`cost_contributions_unreleased_idx` finds the money still to send. Both notification type checks
take the two new types.

Tests: `src/domain/costs.test.ts` releasing, holds, receipts and refunds;
`src/domain/contributions.test.ts` a share released or refunded; `src/domain/cost-changes.test.ts`
the history; `src/domain/ledger.test.ts` what Stripe holds of a payment;
`test/persistence/costs.*` and `test/persistence/contributions.*` the new columns, the sweeps'
queries and the history, on memory and Postgres, with Postgres's checks and cascades;
`src/services/cost-releases.test.ts` releasing, holds, refunds, the sweep, receipts and every
guard, against a fake Stripe; `src/http/routes/costs.test.ts` the receipt and history routes;
`src/jobs/costs.test.ts` the jobs and the consumer; `src/infra/stripe.test.ts` and
`src/infra/stripe.docker.test.ts` transfers; and the notifications', emails', worker's,
permissions' and route matrix's own tests what releases add to them.

## 55. Payouts (#40)

Once a project is done, Troupe works out where everything it holds goes, line by line, and every
owner and member approves that statement by hand. Only then do Troupe's jobs send each person's cut
to their payout account (§48). Income that arrives later is paid out the same way. No person and no
Claude Code moves the money, and nobody has to trust a teammate to pass it on
([ADR 0036](adr/0036-payouts-approved-by-everyone-sent-by-jobs.md)).

```mermaid
sequenceDiagram
  autonumber
  actor Ada as Ada, owner
  actor Grace as Grace, member
  participant API as Troupe API
  participant Worker as Troupe worker
  participant Stripe
  Ada->>API: POST …/complete (§19)
  API-->>Worker: project.completed, through the outbox
  Note over Worker: payout 1 proposed, its statement at version 1, everyone told
  Ada->>API: POST …/payouts/…/approve, statementVersion 1
  Note over API: under the project's lock, the statement worked out again, Ada's approval kept
  Grace->>API: POST …/payouts/…/approve, statementVersion 1
  Note over API: the last approval, so approved, one transfer each, held or pending
  API-->>Worker: payout.send, once the approval commits
  Worker->>Stripe: list the transfers in group payout_…, then make each one not made yet
  Stripe-->>Worker: tr_…
  Note over Worker: each transfer sent and in the ledger, the payout paid once none is left
  Stripe-->>API: transfer.created, transfer.updated, transfer.reversed (§46)
```

### The statement

- **Everything held, in one currency.** A statement pays out what the ledger (§47) holds for the
  project in one currency, Stripe's fees already taken from each income line, less what approved
  payouts haven't sent yet. Its lines add up to that, cent for cent, and never to more.
- **In the order the terms agree** (§40):
  1. Approved costs repaid to whoever paid for them (§52–§54), oldest cost first, when the terms
     say so (`costsRepaidFirst`), in the cost's currency.
  2. Fixed amounts, in the terms' currency, as far as they are earned and not paid already. When
     there isn't enough, each is paid in proportion, and the rest waits for a later payout.
  3. Shares: the rest, divided between the agreement versions that the income not paid out yet
     was paid under, in proportion to that income (income paid under none counts under the version
     in force), and each version's part split by the shares its members earned (ADR 0002).
- **Earned by delivering.** A member's pay in a version is divided evenly between their
  deliverables in it, and each deliverable's part is earned piece by piece, up to its quantity, by
  whoever handed in its approved pieces (§44), oldest approval first. So a part someone else
  finished pays whoever finished it, and a member with no deliverables earns all of it. What a part
  nobody finished would have had goes to everyone who earned theirs, in proportion. A version whose
  shares nobody earned holds its part back, as a `held` line, for a later payout.
- **Who left.** Under `keep_approved` (§40), someone who left keeps what their approved work
  earned; under `forfeit`, they earn nothing, and the others earn it as above.
- **What they owe comes off first.** A member who still owes the project after a refund (below) has
  it taken from what their lines give them (`recoveredCents`), and their transfer sends the rest.
- **Line by line.** Each line is `cost_repaid` (with the cost), `fixed`, `share` (with the agreement
  version) or `held`. Each payee shows `grossCents`, `recoveredCents`, `transferCents` and, of the
  transfer, `costRepaidCents`. The statement also lists the income it covers, oldest first.

### Proposing and approving

- **As the project is done.** Completing a project (§19) proposes a payout in each currency it
  holds money in, by Troupe (`proposedBy: null`), numbered from 1 within the project. Hearing of
  the completion again proposes none where one already waits.
- **Later income.** After that, an owner proposes one: `POST /api/v1/projects/{projectId}/payouts`
  with `{ currency? }`, the terms' currency by default. Only in a done project (409
  `project_not_done`), while none in that currency waits for approval (409 `payout_open`), and when
  there is something to pay out (409 `nothing_to_pay_out`).
- **Everyone, by hand.** Every owner and member, not those still joining, approves the version they
  read: `POST …/payouts/{payoutId}/approve` with `{ statementVersion }`. Approving again changes
  nothing. Anyone may decline instead, saying why in 1 to 1,000 characters: `POST …/decline` with
  `{ statementVersion, comment }` (422 `payout_comment_invalid`). An owner proposes another once it
  is sorted out. A payout no longer waiting answers 409 `payout_not_open`.
- **A new version when the money changes.** When income is recorded or changes before the last
  approval, Troupe works the statement out again. If it changed, it becomes a new version
  (`payout.restated`), and everyone approves again. An answer to an older version is 409
  `payout_statement_superseded`, with the current `statementVersion`.
- **Checked at the last approval.** The last approval works the statement out once more, under the
  project's lock. If it changed, the payout is restated and the approval answers 409 as above. If
  not, the payout is `approved`, and the same unit makes one transfer for each person it pays, and
  enqueues `payout.send`. Two last approvals at once wait for each other on the project's lock, so
  the second sees the first's.

### Sending

- **From Troupe's own balance.** A payout pays out many charges at once, so its transfers draw on
  Troupe's available balance, with no `source_transaction`. Each carries the payout's transfer
  group, `payout_<id>`, and `troupe_project_id`, `troupe_payout_id` and `troupe_transfer_id`.
- **Never twice.** The job claims each transfer (`sendingAt`) in its own unit before calling
  Stripe, so nothing else changes it meanwhile. Its key is
  `transfer:<payoutId>:<membershipId>:<amount>`, naming the amount since a refund can lower a
  transfer not sent yet. Stripe forgets keys after a day, so the job first lists the payout's
  transfers by their group and records any made already.
- **In the ledger.** A sent transfer is a `transfer` entry, negative, for its member, and the part
  of it that repays costs a `cost_repaid` entry, each with Stripe's balance transaction
  (`transfer.sent`). The payout is `paying` while any transfer is left to send, and `paid` once
  none is (`payout.paid`).
- **When Stripe refuses.** A refused transfer is `failed`, keeping why, and fails the job, to run
  again. The hourly sweep starts the sending of each approved or paying payout again.

### Held for a member

- **A payout account first.** A member whose payout account can't receive money (§48) gets a
  `held` transfer, and hears once (`transfer.held`, the notification `payout_held`, in the app and
  by email). The money stays in Troupe's balance for them.
- **Sent once they can.** An account that becomes `enabled` (`payout_account.updated`) starts the
  sending of every payout with a transfer held for its person, keyed by the payout and the change.
- **As long as it takes.** Two weeks on, the sweep reminds the member once
  (`transfer.still_held`, the same notification). The transfer keeps `heldRemindedAt`.

### Refunds after a payout

- **Newest payout first.** When an income line a payout paid out holds less, after a refund or a
  lost dispute (§47), the payouts that covered it give the difference back: the newest first, each
  up to what it covers of the line (`payout.unwound`). A payout's lines give back from the bottom
  of the agreed order up, shares, then fixed amounts, then costs repaid, each kind in proportion to
  what its lines still hold.
- **Each person's part.** What each person's lines give back is a reversal, which a
  `payout.reverse` job takes, keyed by the reversal: off their transfer if it hasn't gone yet, or
  back from their account at Stripe, with `troupe_reversal_id`, as far as Stripe can. What Stripe
  takes back is a `transfer_reversal` entry, positive, for the member. Either way, they hear what
  came back and what is carried (`transfer.reversed`). A reversal waits, failing to run again, while its transfer
  is being sent.
- **What can't come back.** When their account holds too little, the rest is carried: they owe the
  project, and their next transfers in it, in that currency, pay it down first. Nothing stores the
  balance: it is what reversals carried, less what later statements recovered.

### Kept in step with Stripe

The handler `payouts.transfers` takes `transfer.created`, `transfer.updated` and
`transfer.reversed` on Troupe's own endpoint (§46). It reads the transfer from Stripe, every
reversal included, and finds Troupe's transfer by its metadata. One not recorded yet is recorded
as sent, and what came back of one, taken by Troupe or by hand in Stripe's Dashboard, updates
`reversedCents`, the status (`partially_reversed` or `reversed`) and the ledger. Transfers that
aren't a payout's are left alone. The ledger now records `income.updated` for any change to what
an income line holds, a second partial refund too, so payouts hear of each.

| Endpoint                                                       | Who             | Does                                                  |
| -------------------------------------------------------------- | --------------- | ----------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/payouts`                     | owners, members | `{ items, nextCursor }`: newest first                 |
| `GET /api/v1/projects/{projectId}/payouts/{payoutId}`          | owners, members | the statement, who it waits for, and its transfers    |
| `POST /api/v1/projects/{projectId}/payouts`                    | owners          | `{ currency? }`: proposes one, 201                    |
| `POST /api/v1/projects/{projectId}/payouts/{payoutId}/approve` | owners, members | `{ statementVersion }`                                |
| `POST /api/v1/projects/{projectId}/payouts/{payoutId}/decline` | owners, members | `{ statementVersion, comment }`                       |
| `GET /api/v1/me/transfers`                                     | anyone          | `{ items, nextCursor }`: your own, with their project |

A payout shows its number, currency, status, `statementVersion` and `statement`, who proposed it,
the current version's `approvals`, `awaiting` (who hasn't approved it yet), who declined it and why,
its `transfers` (each person's amount, status, what came back and when it went), and when it was
approved, declined and paid. Your own transfer shows its project, payout, amount, the costs it
repays, its currency and status, what came back of it, and when it went: never Stripe's ids or
errors. The policy (§15) adds `payout.read` (owners and members), `payout.propose` (owners) and
`payout.respond` (owners and members), the last two of the `ledger` kind, so they go on in a done
project. No route takes an agent token (401 `agent_token_not_accepted`, §28), and the service
refuses any agent with 403 `agent_not_allowed`: money moves only by what people approve by hand.

Events, to members, each with the payout, its number, statement version, what it holds and its
currency: `payout.proposed` and `payout.restated` (the notification `payout_proposed`, to everyone
who works in the project, in the app and by email), `payout.member_approved`, `payout.approved`
(with how many transfers), `payout.declined` and `payout.paid`; and `payout.unwound`, with the
payout, its number, the income line and what it gives back. Each transfer's, with its person and
amount: `transfer.sent`, to members, and `transfer.held` and `transfer.still_held`, to its person
only. `transfer.reversed`, to its person, says what came back and what is carried. All but
`transfer.still_held` reach the activity feed (§20).

| Job              | When                                                              | Tries                             |
| ---------------- | ----------------------------------------------------------------- | --------------------------------- |
| `payout.send`    | A payout is approved, or a member it holds money for can be paid  | 10, from a minute apart, doubling |
| `payout.reverse` | A payout gives back part of an income line                        | 10, from a minute apart, doubling |
| `payout.sweep`   | Every hour, at 47 past (`47 * * * *`): restarts both, and reminds | Once: the next run takes over     |

The `payouts` consumer proposes payouts on `project.completed`; on `income.recorded` and
`income.updated` it restates an open payout, or unwinds those that paid out more than an income
line holds now; and on `payout_account.updated` it sends what was held. The
sweep starts each send or reversal again at most once an hour, and never calls Stripe itself.

Migration `0051_payouts` adds `payouts`, `payout_approvals`, `transfers`, `payout_unwinds` and
`transfer_reversals`. None cascades from its project, so a project with payouts can't be deleted. Checks keep a payout's statuses and currencies in bounds, its
number and version from 1, its approval and payment with their times, and a decline by someone,
with a comment of 1 to 1,000 characters; `payouts_open_key` keeps one waiting per project and
currency, and every version's approvals stay, one per person. A transfer is one per payout and
membership, with Stripe's `tr_…` id unique, sent with that id and when, never repaying more costs
than it sends, never giving back more than it sent, and keeping an error of 1 to 1,000 characters.
A reversal is one per unwind and person, pending with nothing done, then what came back and what is
carried make up all of it, with Stripe's `trr_…` id. `payouts_status_idx`, `transfers_status_idx`
and `transfer_reversals_status_idx` serve the sweep, and `transfers_user_idx` your own transfers.
Both notification type checks take the two new types.

Tests: `src/domain/payouts.test.ts` the statement's order, earning, versions, unwinds and carried
balances, with properties; `src/domain/allocation.test.ts` weighted allocation;
`test/persistence/payouts.*` the repositories on memory and Postgres, with Postgres's checks;
`test/payouts.pg.test.ts` two last approvals at once, and an approval racing a new version;
`src/services/payouts.test.ts` proposing, approving, holds, lost answers from Stripe, refunds,
carried balances, the sweep and earning by delivery, against a fake Stripe;
`src/http/routes/payouts.test.ts` the routes; `src/jobs/payouts.test.ts` the jobs and the
consumer; `src/infra/stripe.test.ts` and `src/infra/stripe.docker.test.ts` reading and reversing
transfers; and the ledger's, notifications', emails', permissions' and route matrix's own tests
what payouts add to them.

## 56. The money page (#41)

Everyone who works in a project sees the same page of its money: what came in from each source,
what Stripe and the project's costs took, what each person earned and was sent, what is held and
what for, and what the next payout would pay. It is worked out from the ledger (§47), the payouts
(§55) and the costs (§52–§54) on every read, and stored nowhere, so it can't drift from them. It
moves no money.

### What it shows, in each currency

- **Income**, in all, by kind (pledges, §49; sales, §57; settle-ups, #100), and by each source of
  the terms (§40), each as a flow: payments, gross, fees (the payments' own, and their refunds' and
  disputes'), refunded (less refunds that failed), disputed (less what disputes gave back), and
  net. The sources are those of the terms in force, then those only older versions name, then any
  key income counts under that no version names, by its key.
- **Backing**: the campaign's standing pledges now (§49), backers and what they pledged, in the
  campaign's currency.
- **Costs**: those approved and going ahead, members' shares paid in through Troupe (a flow), what
  went to the costs' buyers, what payouts repaid, and the cost money held now.
- **Held now**: everything the ledger holds, and of it, cost money, transfers approved and not sent
  yet (`waitingCents`), and what the next payout would pay out (`toPayOutCents`).
- **Paid out**: what payouts paid out of shares and fixed amounts, less what refunds took back
  since. Members' `earnedCents` add up to it. The payouts follow, newest first, each with its lines
  and payees.
- **The next payout** (`preview`): the statement Troupe would propose now (§55), in the agreed
  order, what each person owes coming off theirs. It is null with nothing to pay out, or while a
  payout waits for approval, which the list has. Before the project is done, it shows what a
  payout would pay if it were. Paying one still takes everyone's approval.
- **Each person**: everyone who works in the project, in the order they joined, then anyone else
  money moved for, such as someone who left. Each row has what the terms pay them; what they
  earned; their shares of costs repaid; what was sent them, what came back and what waits; what
  they owe after refunds (§55's carried balance); their shares of costs released, the buyer's
  included; and the backers and buyers their link brought (§16) and what those paid. Over all
  time, `earnedCents + costsRepaidCents = sentCents − reversedCents + waitingCents − owedCents` for
  everyone, unless someone reversed a transfer by hand in Stripe's Dashboard.

The terms' currency comes first, then any other that money moved in, alphabetically. The page
never names a backer or a buyer: links count them, and `people` names only those who work in the
project or were paid (id, display name and handle).

### A range

`from` and `to` (`[from, to)`) narrow what moved: the ledger's entries by when they happened,
costs by when they were approved and released, payouts listed by when they were proposed, and
earnings by when payouts were approved, less what refunds in the range took back of any payout,
so a range's earnings can be less than nothing. What is held, waiting, owed and pledged, and the
next payout, are as they stand now. A `to` not after `from` is 422 `invalid_filter`.

### The CSV file

`GET …/money.csv` has the same figures, a row per figure:
`currency,section,item,person,handle,metric,value`. Amounts are in units of their currency with
two places, such as `1030.00`, worked out in whole cents; counts are whole numbers. Text anyone
wrote, a source's label or a person's name or handle, that starts with `=`, `+`, `-`, `@`, a tab
or a carriage return gets an apostrophe in front, so a spreadsheet never runs it as a formula, and
is quoted as RFC 4180 says. It comes as an attachment, with `Cache-Control: private, no-store`.

### Your earnings and Claude Code

`GET /api/v1/me/earnings` adds up your own money in every project whose payouts paid you, those
you left included: in each project, and in all, by currency. It never takes an agent.

`money.read` joins the agents' allowlist (§15): a member's Claude Code reads the page with the
read-only tool `get_money_summary`. It returns the project's figures by currency, how many
payouts there were, what the next would pay in all, and its person's own row and part of it:
never another member's row, a payer, or anything that moves money. Source labels come wrapped as
untrusted text (§29). REST routes still refuse agent tokens (401 `agent_token_not_accepted`).

| Endpoint                                     | Who             | Does                                    |
| -------------------------------------------- | --------------- | --------------------------------------- |
| `GET /api/v1/projects/{projectId}/money`     | owners, members | the page, `?from&to`                    |
| `GET /api/v1/projects/{projectId}/money.csv` | owners, members | the page as a CSV file, `?from&to`      |
| `GET /api/v1/me/earnings`                    | anyone          | your own money, in each project and all |

Each currency also lists what the receivers of settled-up sources declared and paid in, month by
month (§58).

There is no migration. The ledger adds up its entries by currency, kind, income kind, source, ref
code and member in one grouped query (`LedgerRepository.totals`); transfers find the projects
whose payouts paid someone (`TransferRepository.projectsOf`); and `PayoutService.preview` works
the next statement out as proposing one would.

Tests: `src/domain/money-summary.test.ts` flows, costs, payouts' parts, members, amounts and the
CSV, its safety with properties; `test/persistence/ledger.*` and `test/persistence/payouts.*` the
new reads on memory and Postgres; `src/services/money.test.ts` a whole project's money worked out
by hand (a cost released, backers and a buyer by link, a settle-up, a payout repaying costs
first, a refund Stripe can't take back from one member, a lost dispute), the next payout against
the one proposed next, a range, access and earnings; `src/http/routes/money.test.ts` the routes,
the file's headers, ranges, access and agent tokens; `src/mcp/tools/money.test.ts` the tool; and
the policy's, the MCP server's and the route matrix's own tests.

## 57. Selling from the page (#38, #144, #147)

While a project's page is open, its owners sell from it: tickets to the event, pre-orders, merch,
or what it made once it is out, such as a course, a preset pack or a zine. An offer can have a
limit, such as the seats at a dinner, and a buyer can buy several at once. Buyers pay on Stripe's
Checkout, through the link of the member who shared it or none. Each sale is income of a source of
the terms paid through Troupe (§40), recorded by the ledger (§47) with that member's ref code, and
split at the next payout (§55). If the project is cancelled (§51), every sale goes back to its
buyer, less Stripe's fee
([ADR 0037](adr/0037-sales-only-once-done-through-troupes-own-prices.md),
[ADR 0044](adr/0044-selling-any-time-the-page-is-open-refunded-on-cancel.md)).

```mermaid
sequenceDiagram
  autonumber
  actor Ada as Ada, owner
  actor Buyer
  participant API as Troupe API
  participant Worker as Troupe worker
  participant Stripe
  Ada->>API: POST …/offers, a draft, any time
  Ada->>API: POST …/offers/{offerId}/activate, any time before it is cancelled
  API-->>Worker: offer.sync, once the unit commits
  Worker->>Stripe: save product troupe_offer_…, make a price for what it charges
  Buyer->>API: POST /api/v1/public/pages/{token}/checkout, offerId, quantity and ref
  Note over API: a purchase holds the quantity, if the offer's limit leaves it
  API->>Stripe: a Checkout in payment mode for the quantity of the offer's price, with Troupe's tag
  API-->>Buyer: checkoutUrl
  Buyer->>Stripe: email and card
  Stripe-->>API: checkout.session.completed, and payment_intent.succeeded (§46)
  Note over API: the purchase is sold; the ledger records the sale under the offer's source, with the ref code (§47)
```

### Offers

- **What an offer is.** A title of 1 to 120 characters on one line, a description of up to 2,000
  (empty is none), a price from 1 to 10,000 units of the currency in whole cents, an https link to
  land on once paid (none sends buyers back to the page), the key of the terms' source its sales
  count under (none means the agreement's only one paid through Troupe), and how many can sell in
  all, from 1 to 100,000, or no limit. Every rule broken is reported at once (422
  `offer_invalid`). A project has at most 50, archived ones included (409 `too_many_offers`).
- **Draft, active, archived.** Owners write drafts before the project is done or after, and put
  them on sale (`active`) at any time too, but neither once it is cancelled (409
  `project_cancelled`). Going on sale takes a source paid through Troupe (409 `sales_not_agreed`;
  `sales_source_unclear` when there are several and the offer names none) and the agreement's
  currency, fixed the first time: an offer that sold in another currency before refuses (409
  `currency_changed`), and a new offer sells in the new one. A terms proposal still open that
  would change the currency or stop paying the offer's source through Troupe refuses it too (409
  `open_terms_conflict`), since accepting it would undo what the sale holds the terms to.
  Archiving takes an offer off the page (409 `offer_archived` when it is already); it can go on
  sale again.
- **The terms keep it.** While an offer is on sale, new terms keep its currency
  (`currency_locked`) and its source, still paid through Troupe (`source_locked`), in the 422
  `terms_invalid` (§40): buyers paid in that currency, and their money is split under that
  source. Taking every offer off the page frees them again.
- **Changes.** Its words, price, landing link and limit change at any time, on sale too, as of
  the version in If-Match (412 `stale_version`): new Checkouts take them. Its source changes only
  off sale (409 `offer_on_sale`). The same fields again change nothing.
- **Who.** Owners write offers, put them on sale and take them off, in the web app only (403
  `agent_not_allowed`). Everyone who works in the project reads them (`offer.read`), in the web
  app or through their own Claude Code with `list_offers` (§29), read only, the owners' texts and
  the landing link marked untrusted. Someone still joining reads none (403 `not_allowed`).
  `offer.edit`, `offer.activate` and `offer.archive` are of the `ledger` kind (§15), so they go on
  in a done project; the service refuses a cancelled one itself.

### Limits and quantities (#147)

- **Several at once.** A buyer buys 1 to 10 in one Checkout (`quantity`, 1 when left out; 422
  `purchase_invalid` for any other whole number), on one line at the offer's price: the sale is
  their price together, one payment and one income in the ledger.
- **Places held.** Each Checkout a buyer opens is a purchase. It holds what it sells while its
  Checkout is open, and until an hour after that ends, in case Stripe's word comes late; once paid,
  it counts as sold. Asking for more than the limit leaves is 409 `sold_out`, its `details.left`
  saying how many are, checked in a unit that locks the offer, before Stripe is called, so two
  buyers never take the last place. A Checkout Stripe never made gives back what it held at once.
  One paid whose word comes after its hold ran out still counts as sold, so in that rare case an
  offer can go past its limit.
- **Settled from Stripe's word.** At the platform endpoint (§46), `checkout.session.completed` and
  `checkout.session.expired` for a payment-mode Checkout that names a purchase
  (`troupe_purchase_id`) settle it: Troupe reads the Checkout back from Stripe, checks that it is
  the purchase's own, and makes it sold once paid, or gives back what it held once expired. A
  purchase settles once; Stripe's word again changes nothing. Checkouts are card only, so a
  completed one is paid.
- **What sold stays sold.** A refund, a dispute or a cancelled project gives no place back: the
  limit counts what was paid for. Owners can lower a limit below what sold, which leaves nothing
  to buy, or raise it to sell more.
- **What shows.** Everyone who works in the project reads each offer's `limit`, `sold` (paid for,
  in all) and `left` (the limit, less what sold and what open Checkouts hold; null without a
  limit), in the web app and through `list_offers`. The page shows `left` for each offer on sale.

### If the project is cancelled

- **Every sale goes back.** Cancelling a project (§51) queues `sales.refund` in the same unit. The
  job reads the project's sales from the ledger, a hundred at a time, and refunds each what its
  buyer paid, less the share Stripe kept as its fee and anything given back already (the same
  `refundableCents` as a pledge's, §49): Troupe never pays Stripe's fees. Each refund's key names
  the sale and its amount, and Stripe never gives back more than is left of a payment, so the job
  runs again safely.
- **What waits, and what doesn't.** A sale whose fee the ledger hasn't recorded yet waits: the job
  refunds the rest, then fails so that it runs again, up to ten times, a minute apart, then
  doubling. A disputed payment is the bank's to settle, so it is left alone, with a warning in the
  log. A project that isn't cancelled gives nothing back.
- **Paid after.** A Checkout opened before the project was cancelled may still be paid within the
  hour it stays open. When the ledger records a sale of a cancelled project, it queues the refund
  again, for that sale (`sales-refund:{projectId}:{incomeId}`).
- **Nothing was spent.** A project is cancelled only before anyone was paid out of it (§51), and
  payouts wait for a done project (§55), which is never cancelled: buyers' money is still in
  Troupe's balance when it goes back. The ledger records each refund from Stripe's webhook (§47).

### In Stripe

- **A product under Troupe's own id.** Going on sale, and any change while on sale, queues
  `offer.sync`. The job saves the offer's product as `troupe_offer_{offerId}`: it renames the one
  Stripe has, or makes it, so a retry never makes a second, whatever the title is by then. Then it
  makes a price for what the offer charges, keyed by the offer, its currency and the amount.
  Prices never change in Stripe: a new amount is a new price, and an amount the offer charged
  before finds the price made for it while Stripe keeps the key, a day. Troupe keeps the product,
  the price, what it charges and the version it was made for, only while the offer is still at
  that version (`OfferRepository.recordSync`), so an owner's change while Stripe answered queues
  its own sync. The job runs up to ten times, a minute apart, then doubling. A buyer who comes
  before it has them made at once.
- **The Checkout.** `POST /api/v1/public/pages/{token}/checkout` takes `offerId`, `quantity` and
  the link's `ref`, with no sign-in. The page must be open (404 `page_not_found`) and the offer on
  sale on it (404 `offer_not_found` for a draft, an archived offer, another project's or none).
  Troupe opens Stripe's Checkout in payment mode for the quantity of the offer's price, with no
  customer: Stripe asks the buyer for an email, and Troupe never sees the card. It expires within
  the hour, and names its purchase and offer in its metadata. The payment carries
  Troupe's tag (§47): `sale`, the offer's source, the offer as `troupe_origin_id`, and the ref code
  when it is a current member's; any other is dropped, as on the page (§37). Buyers land on the
  offer's link once they have paid, or back on the page with `?bought={offerId}`; cancelling goes
  back to the page. The answer, `{ checkoutUrl }`, carries the page's headers (§37) and
  `Cache-Control: no-store`, so no cache and no idempotent replay keeps it, and it is never
  logged. Each address starts at most 20 purchases an hour (`PURCHASES_PER_HOUR`), besides the
  page's own limit (429 `rate_limited`).
- **Recorded as income.** The ledger records the sale from its payment (§47): income of kind
  `sale` under the offer's source, with the ref code, and the buyer's email and country for owners.
  The money page (§56) counts it in sales and in the buyers the member's link brought, and the next
  payout splits it (§55). A Checkout opened before its offer was archived still takes its payment
  within the hour it stays open, and that sale counts like any other.
- **On the page.** The public page (§37) lists the offers on sale, oldest first, with their id,
  title, description, price, currency and how many are left (null without a limit).

| Endpoint                                                      | Who              | Does                                    |
| ------------------------------------------------------------- | ---------------- | --------------------------------------- |
| `GET /api/v1/projects/{projectId}/offers`                     | owners, members  | `{ items }`, oldest first, archived too |
| `POST /api/v1/projects/{projectId}/offers`                    | owners           | writes a draft, 201 with its ETag       |
| `GET /api/v1/projects/{projectId}/offers/{offerId}`           | owners, members  | the offer, with its ETag                |
| `PATCH /api/v1/projects/{projectId}/offers/{offerId}`         | owners           | changes it, as of If-Match              |
| `POST /api/v1/projects/{projectId}/offers/{offerId}/activate` | owners           | puts it on sale, as of If-Match         |
| `POST /api/v1/projects/{projectId}/offers/{offerId}/archive`  | owners           | takes it off the page, as of If-Match   |
| `POST /api/v1/public/pages/{token}/checkout`                  | anyone with link | `{ checkoutUrl }`, 201                  |

An offer shows its fields, its status, currency and source, when it went on sale and when it was
archived, who wrote it and its version: never Stripe's ids. Events, to members, each with the
offer, its version and title: `offer.created`, `offer.updated`, `offer.activated` (with its price
and currency) and `offer.archived`, all in the activity feed (§20).

Migration `0052_offers` adds `offers`, with an index leading with its project, then when it was
written. Checks keep its status, title, description, price, https link, source key and currency in
range; a currency and a source exactly when it went on sale; an archived offer's time; and Stripe's
product and price made together, the product under Troupe's id, the price an id of Stripe's and
charging a price in range, for a version the offer has had. Its project's key cascades, through
the index; its writer's doesn't (§63).

Migration `0058_purchases` adds the offer's limit, as `sale_limit` (`limit` is a keyword in SQL),
from 1 to 100,000, and `purchases`: each with its project, offer, quantity (1 to 10), status
(`open`, `paid` or `expired`), Stripe's Checkout, when that expires and when it was paid. Checks
keep the quantity and status in range, the Checkout an id of Stripe's, a paid purchase paid
through its Checkout and exactly when it says when, and its times in order. It goes with its offer
and project, through an index leading with its project then its offer, which the tally reads, and
one on its offer. No buyer's details: those stay with the sale's income (§47).

Tests: `src/domain/offers.test.ts` the rules, going on sale, archiving and syncing, what is left of
a limit, and a property that keeps any run of changes consistent; `src/domain/purchases.test.ts` a
purchase's life and what it holds; `test/persistence/offers.*` and `test/persistence/purchases.*`
the stores on memory and Postgres, the tally, their checks and their cascades;
`src/services/offers.test.ts` writing, going on sale, the
product and price made once when Stripe's answers are lost, a new price for new buyers, a change
racing the job, buying through a member's link into the ledger, refs that are no member's, the job
beaten by a buyer, what isn't on sale, archiving and the page, the terms an offer on sale holds,
the refunds of a cancelled project, fees waited for, disputes left alone and a sale paid after
it was cancelled, and several bought at once, places held and refused, given back by an expired or
never-made Checkout, and settled only from a purchase's own; `src/http/routes/offers.test.ts` the
routes, versions, the Checkout's headers, limits and quantities, and the purchase limit;
`src/mcp/tools/offers.test.ts` `list_offers`; `src/jobs/offers.test.ts` the jobs;
`src/infra/stripe.test.ts` and `src/infra/stripe.docker.test.ts` the product, the price and a
Checkout that sells one or several of a price; and the policy's, the MCP server's and the route
matrix's own tests.

## 58. Settling up (#100)

Some of what a project earns lands with one member: AdSense on a shared upload (YouTube pays only
its uploader), a brand deal for the project, any other income outside Troupe. The terms name who
receives each such `settled_up` source (§40). Each month, that member declares what came in, with
links and files that show it, and pays it in through Stripe's Checkout. The payment carries
Troupe's tag, so the ledger records it as income of its source (§47) and the next payout splits it
(§55). Troupe can't see anyone's AdSense: it keeps the record, shows it to everyone in the
project, and reminds each receiver every month
([ADR 0038](adr/0038-settle-ups-declared-monthly-paid-in-through-checkout.md)).

```mermaid
sequenceDiagram
  autonumber
  actor Grace as Grace, receiver
  participant API as Troupe API
  participant Worker as Troupe worker
  participant Stripe
  Worker->>API: settle-up.remind, hourly: last month, from 9:00 on the first
  API-->>Grace: settle_up_due, in the app and by email
  Grace->>API: POST …/settle-ups, the month, the amount, links and files
  Grace->>API: POST …/settle-ups/{settleUpId}/pay
  API->>Stripe: a Checkout in payment mode, with Troupe's tag
  API-->>Grace: checkoutUrl
  Grace->>Stripe: card
  Stripe-->>API: payment_intent.succeeded (§46)
  Note over API: the ledger records settle_up income under the source (§47)
  Stripe-->>API: checkout.session.completed
  Note over API: the settle-up is paid, once
```

### Declaring

- **What a declaration is.** One of the terms' `settled_up` sources, by its key, for one month
  (`YYYY-MM`, in the project's time zone), from the project's first month to this one; what came
  in, in whole cents of the terms' currency: 0 when nothing did, or from 1 to 100,000 units; up to
  5 https links and 5 of the project's complete files that show it, a video going as a link; and a
  note of up to 2,000 characters. Every rule broken is reported at once (422 `settle_up_invalid`:
  `not_settled_up`, `month_invalid`, `month_too_early`, `month_in_future`, `amount_invalid`, the
  links' and files' codes, `note_too_long`), and then every file the project doesn't hold whole
  (`file_not_found`, `file_incomplete`, `not_a_file` for a link, `video_file`). A source that
  lands with someone else is refused before anything else (403 `not_receiver`, with the source's
  key). The terms in force decide: a source handed to another member is theirs to declare from
  then on.
- **Nothing at all.** A declaration of 0 is `paid` at once: there is nothing to pay in, and the
  month stops being reminded.
- **One at a time.** A source's month takes one declaration waiting to be paid in (409
  `settle_up_open`) and at most 20 in all, cancelled ones included (409 `too_many_settle_ups`).
  The project's row lock makes declarations of a month take turns, and a partial unique index
  backs it. A paid declaration never changes: a correction is another declaration for the month.
- **Who.** Only a source's receiver declares it (`settle_up.declare`, then the terms' receiver),
  pays one in (`settle_up.pay`) and cancels one (`settle_up.cancel`), the last two as its declarer
  (`own` grants), all in the web app only (403 `agent_not_allowed`). Everyone who works in the
  project reads every declaration and what shows it (`settle_up.read`), in the web app or through
  their own Claude Code with `list_settle_ups` (§29), read only, the note, links and file titles
  marked untrusted. Someone still joining reads none (403 `not_allowed`). The writes are of the
  `ledger` kind (§15): settled-up income keeps coming in once the project is done. The service
  refuses declaring and paying in once a project is cancelled (409 `project_cancelled`).

### Paying in

- **The Checkout.** `POST …/settle-ups/{settleUpId}/pay` opens Stripe's Checkout in payment mode
  for what was declared, cards only, with no customer: Stripe asks for an email, and Troupe never
  sees the card. It expires within the hour. The payment carries Troupe's tag (§47): `settle_up`,
  the source, and the settle-up as `troupe_origin_id`, with no ref code; the Checkout carries it
  too. Paying in lands back on the settle-up's page in the web app, `?paid=1` once paid. The answer,
  `{ checkoutUrl, expiresAt }`, comes with `Cache-Control: no-store`: Troupe never keeps or logs
  the page, only the Checkout's id and when it ends.
- **Once per attempt.** A Checkout open for more than 10 minutes yet is handed out again. Otherwise
  the next attempt is taken in a unit first, the last Checkout ended, and a new one opened under
  the key `settle-up:{id}:pay:{attempt}`, so a retry never opens a second for the same attempt.
  One completed meanwhile is found paid instead (409 `settle_up_paid`), and one opened while
  another request changed the settle-up is ended again (409 `settle_up_changed`). Stripe is never
  called inside a unit.
- **Paid, once.** At the platform endpoint (§46), `checkout.session.completed` and
  `checkout.session.async_payment_succeeded` for a payment-mode Checkout bring the settle-up it
  is tagged with in line: a paid Checkout marks a declared settle-up `paid`, with its payment,
  under its row lock, so a webhook delivered twice changes it once. Checkouts of anything else
  are left alone. The ledger records the income from the payment itself (§47), whichever comes
  first: kind `settle_up` under the source, which the money page counts (§56) and the next payout
  splits (§55). Stripe's fee comes out of it, as from any income.
- **Cancelling.** Its declarer cancels a declaration not paid in yet, to declare the month again:
  its Checkout ends first, and one paid meanwhile makes it paid instead (409 `settle_up_paid`).
  A payment Stripe still takes for a cancelled one stays in the ledger, split like any income; the
  settle-up stays cancelled and the log says so (`settle-up paid in once cancelled`).

### Reminders

Every hour at 7 past, `settle-up.remind` (attempts 1: the next run replaces one that failed) looks
at each project not cancelled whose agreement in force settles up a source. From 9:00 on the
first of a month, in the project's time zone, it reminds each such source's receiver of last month
while nothing for it is declared (a cancelled declaration doesn't count), once
(`settle_up_reminders`, one row per project, source and month). Only the months from the release
date's to the end date's count, or the release month and the 11 after it without an end date;
none without a release date. A receiver no longer in the project isn't reminded. The event
`settle_up.reminded`, to the receiver only, becomes the notification `settle_up_due` with the
source's key and label and the month, in the app and by email, linking to the project's
settle-ups; it names no actor, as Troupe sends it.

| Endpoint                                                           | Who             | Does                                       |
| ------------------------------------------------------------------ | --------------- | ------------------------------------------ |
| `GET /api/v1/projects/{projectId}/settle-ups`                      | owners, members | a page, newest first, `?sourceKey&status`  |
| `POST /api/v1/projects/{projectId}/settle-ups`                     | the receiver    | declares, 201                              |
| `GET /api/v1/projects/{projectId}/settle-ups/{settleUpId}`         | owners, members | the settle-up                              |
| `POST /api/v1/projects/{projectId}/settle-ups/{settleUpId}/pay`    | its declarer    | `{ checkoutUrl, expiresAt }`, never cached |
| `POST /api/v1/projects/{projectId}/settle-ups/{settleUpId}/cancel` | its declarer    | cancels it while it waits to be paid in    |

A settle-up shows its source, month, amount and currency, its status, links, the files the project
still holds, its note, who declared it and when, and when it was paid or cancelled: never Stripe's
ids. Events, to members, each with the settle-up, its source, month, amount, currency, status and
declarer: `settle_up.declared`, `settle_up.paid` (from Troupe, for the declarer) and
`settle_up.cancelled`, all in the activity feed (§20); `settle_up.reminded` is the receiver's alone
and stays out of it. The money page (§56) lists each source's months in each currency: the
declarations made in the range that aren't cancelled, what they add up to, and what of it was paid
in by the range's end, with the CSV's `settle_ups` rows.

Migration `0053_settle_ups` adds `settle_ups`, with two indexes leading with its project, one then
by when it was declared and the other by source and month, and a unique one on the project, source
and month where it waits to be paid in; and `settle_up_reminders`, keyed by project, source and
month. Checks keep its status, source key, month, amount, currency, evidence, note, Checkout and
payment ids in range, paid exactly when it has a time paid and a payment unless nothing was
declared, cancelled exactly when it has a time cancelled, and nothing declared paid at once without
a Checkout. Both tables' project keys cascade, through those indexes; their people's don't (§63).
`settle_up_due` joins both notification type checks.

Tests: `src/domain/settle-ups.test.ts` the rules, every error at once, the state of a settle-up,
and months in time zones, with a property for adding months; `test/persistence/settle-ups.*` the
store on memory and Postgres, the reminders' projects, its checks, its index and its cascade;
`src/services/settle-ups.test.ts` declaring as the receiver only, the terms in force, months in the
project's time zone, nothing paid at once, one waiting at a time, files, paying in through
Checkout into the ledger, a webhook delivered twice, Checkouts handed out again or replaced,
cancelling, a payment racing a cancel, and reminders by time zone, terms, declarations and
membership; `src/http/routes/settle-ups.test.ts` the routes and the money page;
`src/mcp/tools/settle-ups.test.ts` `list_settle_ups`; `src/jobs/settle-ups.test.ts` the job;
`src/services/money.test.ts` the months on the money page to the cent; and the policy's, the
notifications', the MCP server's and the route matrix's own tests.

## 59. Credits (#101)

When a project ships, everyone who made it gets a credit on their profile: the project, the role
they had, the day it was released, and how many backers and buyers their link brought. A credit is
made once, in the unit that completes the project, and keeps what it says from then on; the counts
are read from the ledger each time, so later sales count
([ADR 0039](adr/0039-credits-made-when-a-project-ships-counted-from-the-ledger.md)).

Each credit is a badge that opens the project's page with the member's own link (`pageUrl`, #194),
so a visitor who backs or buys from it counts toward that credit. Once the page closes, `pageUrl`
is null and the badge stays, without a link.

```mermaid
sequenceDiagram
  autonumber
  actor Ada as Ada, owner
  participant API as Troupe API
  actor Grace as Grace, co-member
  Ada->>API: POST /api/v1/projects/{projectId}/complete
  Note over API: one unit: the project is done, and everyone who made it has a credit
  API-->>Ada: credit.created, to each member alone
  Grace->>API: GET /api/v1/creators/ada/credits
  Note over API: the credits Ada shows, with her link's backers and buyers, counted now
  API-->>Grace: a page of credits
```

### Who gets one

- **Everyone who made it.** Completing a project (§19) credits, under its row lock, every owner
  and member still in it, and everyone who left after one of their parts was approved (§44).
  Someone still joining never agreed the terms (§39), someone who left with nothing approved did
  none of the work, and a deleted account (§13) is gone: none of them gets one.
- **Once.** A person has one credit per project (`credits_project_user_key`), and making one they
  already have does nothing, so asking again never makes a second or announces it twice.
- **What it says.** The project's title when it was completed. The open role they were picked for
  (§36), as it was called then; otherwise `Organizer` for an owner and `Member` for anyone else.
  The release date the terms in force agreed (§40), or else the day the project was completed, in
  its time zone. None of it changes afterwards: a credit records what shipped.

### Counts, never money

Each credit keeps its member's ref code (§16). Whenever credits are read, the ledger (§47) counts
the payments that code brought into the project, as the money page counts each member's (§56):
entries of kind `income`, pledges as `backers` and sales as `buyers`. Every currency counts, a
refund or a dispute takes no one away, and a sale after the release counts once the ledger has its
money. A credit never shows what anyone paid or earned. `income_project_ref_code_idx` answers the
count, and the income list's filter by ref code too.

### Who sees them

- **Where the profile goes.** `GET /api/v1/creators/{handle}/credits` lists a creator's credits to
  whoever may see their profile (§14): the person, those who share a current project with them,
  and an owner reviewing their open application (§38). Anyone else gets `creator_not_found`, the
  same 404 as a handle nobody holds. It counts against the per-user lookup limit, as the profile
  does.
- **Hidden.** A member hides a credit, or shows it again, with
  `PATCH /api/v1/me/credits/{creditId}` and `{ hidden }`, in the web app only (403
  `agent_not_allowed`). Profiles leave hidden credits out, even for the member themself; only
  `GET /api/v1/me/credits` lists them, with `hidden`. Anyone else's credit is a 404
  `credit_not_found`, like one that doesn't exist.
- **Order.** Latest release first, then newest; the cursor holds the last credit's release day and
  id, read backwards on `credits_user_released_on_idx` (§23).

| Endpoint                                | Who                         | Does                                     |
| --------------------------------------- | --------------------------- | ---------------------------------------- |
| `GET /api/v1/creators/{handle}/credits` | whoever may see the profile | a page of the credits shown, counted now |
| `GET /api/v1/me/credits`                | anyone signed in            | a page of their own, hidden ones too     |
| `PATCH /api/v1/me/credits/{creditId}`   | its member, in the web app  | `{ hidden }`: hides or shows it          |

A `Credit` shows its id, the project's title, the role's, the release day, `backers` and `buyers`;
a `MyCredit` adds the project's id, `hidden` and when it was made. The event `credit.created`,
from whoever completed the project and to its member alone, carries the credit, the person, the
role, the release day and whether they had left after an approved part (`approvedPart`): it shows
in their activity feed (§20) and nobody else's.

### Deleting an account

People are anonymized, never deleted (§13), so a credit's key to its person doesn't cascade (§63).
The `credits` consumer of `user.deleted` deletes all of the person's credits (`credits deleted`,
with how many). Only a forming project can be deleted, so a project with credits never is; the key
to it cascades all the same, through the unique index, which leads with the project.

Migration `0054_credits` adds `credits`, with its unique index on project and person and
`credits_user_released_on_idx` for a person's list. Checks keep the titles' lengths, the ref
code's alphabet and `updated_at` no earlier than `created_at`. It also adds
`income_project_ref_code_idx` on `income`.

Tests: `src/domain/credits.test.ts` who earns a credit, its role title, its release day in time
zones, and hiding; `test/persistence/credits.*` the store on memory and Postgres, its checks, its
unique index and its cascade, and the ledger contract the counts by ref code;
`src/services/credits.test.ts` completing with owners, members, someone joining, leavers with and
without an approved part and a deleted account, role titles, release days, once, the events,
counts that match the money page and grow with later sales, who sees which credits, hiding, paging
and deleting an account's; `src/http/routes/credits.test.ts` the routes, their 404s and 400s, and
the lookup limit; `src/jobs/credits.test.ts` the consumer; and the route matrix's own tests.

## 60. Security (#57)

The [threat model](security/threat-model.md) says what an attacker could want, where they could
reach it and what stops them, with the code or the test behind each mitigation. The
[ASVS review](security/asvs-l1.md) checks the same code against OWASP's level 1 requirements, and
[SECURITY.md](../SECURITY.md) says how to report a vulnerability and how quickly a vulnerable
dependency is fixed. This section is what #57 added to the code.

### The security log

Each person has a log of what touched their account
([ADR 0040](adr/0040-security-log-per-person-built-from-events.md)):

| Entry                                                                       | When                                                              | Whose log            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------- |
| `agent_token.created`, `agent_token.revoked`                                | a token is made or revoked (§28)                                  | the token's person   |
| `agent_token.first_used`                                                    | a token's first call                                              | the token's person   |
| `payout_account.created`, `payout_account.updated`                          | a payout account is made, or Stripe changes its status (§48)      | the account's person |
| `payout.member_approved`, `cost.member_approved`, `project.cancel_approved` | they approve a payout (§55), a cost (§52) or a cancellation (§51) | whoever approved     |
| `member.role_changed`                                                       | their role in a project changes (§16)                             | the member           |
| `data_export.requested`                                                     | they ask for an export of their data (§61)                        | the person           |

- **Built from events.** The `security-events` consumer of the outbox (§10) keeps each of these
  events in its person's log, keyed by the event's id, so a redelivered event adds nothing.
  `securityEventOf` decides whose log it is; a token or account event whose audience isn't
  exactly one person is left out.
- **First use.** A token's first call records `agent_token.first_used` in one unit with a
  conditional update of its last use (`where last_used_at is null`): of two first calls at once,
  exactly one records it. Later calls move `last_used_at` at most once a minute, as before (§28).
- **Reading it.** `GET /api/v1/me/security-events` lists a page of the person's own log, newest
  first: each entry's type, project if any, who did it (a deleted account shows as such), how
  (`web`, `claude_code` or `system`), the event's details, never a secret, and when. Agent tokens
  never reach `/api`, so only the person reads it. The cursor holds the last entry's time and id,
  read backwards on `security_events_user_idx` (§23).
- **Deleting an account.** The consumer of `user.deleted` deletes the person's log, and logs
  `security events deleted` with how many. Its keys to people don't cascade (§63).

### Guards

| Test                                 | What it holds                                                                                                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/http/route-permissions.test.ts` | Every route's access, and now the rate limits it counts against: `global` on every `/api` route, and `lookup`, `page`, `pledge`, `purchase`, `export` or `privacy` where the matrix says, exactly                 |
| `src/mcp/tool-guard.test.ts`         | Reading the MCP tools with TypeScript's type checker: no tool reaches a service method kept for people (applicants, terms, members, approvals, money, tokens), and every method tools reach is on a reviewed list |
| `src/http/public-responses.test.ts`  | From a scene with a plan, a campaign, a pledge, an invitation and an offer, no public answer holds an email, an id, the plan, a ref code or a Stripe id                                                           |
| `src/http/public-fuzz.test.ts`       | fast-check sends random paths, queries, headers and bodies to every public route and to `/mcp`: no answer is a 500 or shows a stack, a query or a module path, and every refusal is a problem document            |

A method that tools newly reach fails the tool guard until it is added to its list, so each one is
reviewed; a method kept for people that no longer exists fails it too.

### Time limit and headers

- **Time limit.** A request under `/api` still running after `REQUEST_TIMEOUT_MS` (30 seconds by
  default, 1 to 120) gets **504** `request_timeout`, with the request id, and a warning is logged.
  What it started may still finish, so a write sent with an `Idempotency-Key` is safe to send
  again: once done, it replays (§8). Realtime streams and uploads to the local driver stay open,
  and `/mcp` is outside `/api`.
- **Headers.** Besides `secureHeaders`' own, every answer carries
  `Strict-Transport-Security: max-age=31536000; includeSubDomains` and
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox`: answers are JSON
  and files to save, so nothing in one may run, load or be framed. The API's reference at
  `/api/docs` is the one page, and goes without it, as its viewer needs scripts.
- **Dependencies.** `pnpm audit --prod` finds nothing, and the image installs production
  dependencies only. ESLint refuses `eval` and `new Function`.

Migration `0055_security_events` adds `security_events`, with checks on its type and channel, and
`security_events_user_idx` on person, time and id. Its keys to the person and to whoever acted
don't cascade.

Tests: `src/domain/security-events.test.ts` whose log each event belongs in;
`test/persistence/security-events.*` the store on memory and Postgres, its checks and its keys;
the agent tokens contract and service tests the first use, once under a race;
`src/services/security-events.test.ts` the log through a token's life, a role change, paging,
duplicates and deleting an account; `src/jobs/security-events.test.ts` the consumer;
`src/http/routes/security-events.test.ts` the route; `src/http/middleware/request-timeout.test.ts`
the 504 and what stays open; `src/http/app.test.ts` the headers; and the four guards above.

## 61. Privacy (#58)

Members, applicants, backers and buyers own their data. Troupe lets each of them export it and
delete it, and keeps only what it needs, for as long as it needs it, while money records stay
whole. The [data inventory](privacy/data-inventory.md) lists every personal field: where it lives,
why it is kept, for how long and who sees it. This section is how the code does it
([ADR 0041](adr/0041-accounts-deleted-here-first-exports-kept-in-postgres.md)). The privacy policy
and the terms are Jainder's to write.

| Endpoint                                          | Who                        | What                                                         |
| ------------------------------------------------- | -------------------------- | ------------------------------------------------------------ |
| `POST /api/v1/me/data-exports`                    | the person, in the web app | **202** an export, made in the background                    |
| `GET /api/v1/me/data-exports`                     | the person                 | their exports from the last week, newest first, with a state |
| `GET /api/v1/me/data-exports/{exportId}/download` | the person                 | **200** the archive, as a file                               |
| `DELETE /api/v1/me?deleteMessages=`               | the person, in the web app | **204** their account deleted                                |
| `POST /api/v1/public/privacy/requests`            | anyone                     | **202** a link emailed to confirm an export or an erasure    |
| `POST /api/v1/public/privacy/requests/confirm`    | whoever holds the link     | **200** what the request did                                 |

None of it goes through a project's policy (§15), so a done project holds none of it up.

### Exporting one's data

- **Asking.** Only the person, in the web app: an agent token never reaches `/api` (401
  `agent_token_not_accepted`, §28), and the service refuses an agent itself (403
  `agent_not_allowed`). One at a time, under the person's row lock: 409 `data_export_in_progress`
  while the last one is being made. The `export` limit allows 3 a day per person. Asking records
  `data_export.requested` in their security log (§60) and queues `data-exports.build` (5 attempts,
  60 seconds doubling, 5-minute timeout).
- **The archive.** `PersonalData.collect` (`src/services/personal-data.ts`) gathers, in one JSON
  document of format `troupe-export/1`, every part the inventory lists: profile, notification
  settings, memberships current and left, applications with their files' names, the messages they
  wrote and haven't deleted, every task assigned to them in any project, the parts they handed in,
  settle-ups, shares of costs, earnings as their money page shows them (§56), transfers, credits,
  agent tokens and their security log. Other people appear only through the titles of the projects
  and roles they shared; a token shows its prefix, never its secret. An `about` field says what the
  file holds, and amounts are in cents. `src/services/__golden__/data-export.json` is a whole one.
- **Kept in Postgres.** The archive is text in `data_exports.archive`, stored compact, with its
  size: Troupe keeps no files of its own. It is ready for 7 days (`DATA_EXPORT_TTL_MS`), then 410
  `data_export_expired`, and the sweep deletes it. A pending export older than an hour
  (`DATA_EXPORT_STALE_MS`) has failed, as its job gave up long before: it shows as `failed`, no
  longer stops a new one, and the sweep deletes it.
- **The email.** `data-export-ready` says until when the export is ready and links to
  `/settings/data` in the web app, never to the file, so a forwarded email gives nothing away.
- **Downloading.** With the person's own session: 409 `data_export_not_ready` while it is made or
  `data_export_failed`, and 404 `data_export_not_found` for anyone else's. The answer is the JSON
  with `Content-Disposition: attachment; filename="troupe-data-<day>.json"` and
  `Cache-Control: private, no-store`.
- **Once.** The job saves the archive only while its export is still pending, so a second run
  changes nothing. An account deleted meanwhile gets no email, and its exports go with it.

### Deleting an account

- **Troupe first.** `DELETE /api/v1/me` runs in one unit: with `deleteMessages=true` it deletes
  every message the person wrote, each as if they had deleted it themselves (`message.deleted`);
  then `UserSyncService.deleteLocally` anonymizes them and records `user.deleted` (§13), and
  `identity.delete-user` is queued. **204.** From then on their session gets 401
  `account_deleted`. Without `deleteMessages` their messages stay, under "Deleted user". It is
  only for the person, in the web app, as exports are.
- **Then Clerk.** `identity.delete-user` (10 attempts, 60 seconds doubling) deletes them in Clerk
  with `DELETE /v1/users/{id}`; Clerk's 404 counts as done, and any other failure is retried.
  Clerk's own `user.deleted` webhook then finds them deleted already, and changes nothing.
- **What follows.** The consumers of `user.deleted` act as it is delivered: memberships end (§16),
  which cancels the project's shared costs not released yet and gives back what was paid for them,
  less Stripe's fee (§54), and hands a last owner's project to the earliest member; `applications`
  withdraws their open applications and deletes their files (§38); `data-exports` deletes their
  exports; and their agent tokens, notifications, credits and security log are deleted (§28, §27,
  §59, §60).
- **Money stays.** Income, ledger entries, costs, payouts, transfers and settle-ups keep pointing
  at the anonymized person, so every project's books still add up. Decided applications go with
  the sweep below.

### Requests by email

Backers and buyers have no account, so they ask by email:

- **Asking.** `POST /api/v1/public/privacy/requests` with `{ "email", "kind": "export" | "erase" }`
  answers **202**, with no body, whether or not Troupe keeps anything under the address: the
  answer gives nothing away. 422 `invalid_email_address`; 503 `privacy_requests_unavailable` while
  email is off, as nobody could confirm. The `privacy` limit allows 5 an hour per client address,
  counting asks and confirmations, and the email is throttled like any public form's (§11).
- **The link.** `privacy-request` emails `<web>/privacy#token=<token>`: 32 random bytes, base64url,
  in the fragment, so it never reaches a server's log. Troupe keeps only its SHA-256, and the link
  works once, for 24 hours (`PRIVACY_REQUEST_TTL_MS`).
- **Confirming.** `POST /api/v1/public/privacy/requests/confirm` with `{ "token" }` runs the
  request under its row lock and marks it done. An export answers with everything kept under the
  address: pledges, payments and invitations, with their projects' titles. An erasure answers with
  how many of each it changed. A link unknown, used or expired is 404
  `privacy_request_not_found`. The answer is `no-store`, so a retry with the same
  `Idempotency-Key` is 409 `idempotency_response_not_kept`, never a copy of someone's data (§8).
- **Erasing.** Each pledge the backer could still cancel themselves is cancelled (§49), and the
  address is removed from every pledge (`PledgeService.forgetBacker`) and every payment
  (`income.payer_email`); invitations to it are deleted. A pledge already locked by its deadline
  is still charged as agreed, and its backer is then emailed nothing. Stripe's customer and
  payment stay, as Stripe's own records. The suppression list keeps only hashes (§11), so an
  unsubscribe still holds.
- **Kept.** A done request drops its address and is deleted 30 days later
  (`DONE_PRIVACY_REQUEST_RETENTION_MS`); a pending one is deleted once its link expires.

### Retention

`maintenance.purge-expired` (§9) runs each sweep with its own cutoff, outside a unit:

| What                                                     | Window                                   | Constant                              |
| -------------------------------------------------------- | ---------------------------------------- | ------------------------------------- |
| Decided applications, with their files and owners' notes | 90 days after the decision               | `DECIDED_APPLICATION_RETENTION_MS`    |
| Closed invitations                                       | 90 days after they closed                | `CLOSED_INVITATION_RETENTION_MS`      |
| A pledge's email, never charged                          | 30 days after its campaign ended         | `UNCHARGED_PLEDGE_EMAIL_RETENTION_MS` |
| Exports                                                  | once expired; pending ones after an hour | `DATA_EXPORT_STALE_MS`                |
| Requests by email                                        | once expired; done ones after 30 days    | `DONE_PRIVACY_REQUEST_RETENTION_MS`   |
| Agents' tool calls, notifications                        | 90 days                                  | `AGENT_CALL_RETENTION_MS`, …          |
| Emails, events, webhook deliveries, Stripe's events      | 30 days                                  | `EMAIL_RETENTION_MS`, …               |
| Idempotency keys, page visitors                          | 24 hours, 1 hour                         | §8, §37                               |

- **Uncharged emails.** A pledge that will never be charged (cancelled, released or dropped, §50)
  loses its address once its campaign has been over 30 days; a charged one keeps it, for refunds
  (§51), until its backer asks to be erased. `pledges.email` is nullable for that, and every place
  that emails a backer skips a pledge without one.
- **Sweeps and kits.** A member's kit counts the applications their link brought from the rows
  that are left (§42), so the count drops as decided applications are swept.
- **Stripe's events at 30 days.** #58 named 90 days for webhook and Stripe event payloads. They stay
  at the 30 days of §13 and §46: the ledger keeps what money needs (§47), and a payload holds a
  customer's details, which Troupe keeps no longer than it must.

### Logs

A request's log line has its method, path, status, time, user id and token id, never a query string
or a project page's token (§37), and its client address only at debug level. `src/http/logs.test.ts`
runs every kind of link, a request by email confirmed, a call from Claude Code, an export made and
downloaded, an account deleted and every email sent, and checks that no email address and no token
reaches the log. Locally, `EMAIL_MODE=log` writes each email to the log instead of sending it,
address and links included; production refuses that mode (§11).

Migration `0056_privacy` adds `data_exports` (`data_exports_ready_check`: a ready export has its
archive, size, ready and expiry times, and a pending one none of them; its key to the person
doesn't cascade, §63) and `privacy_requests` (a unique token hash, checked as SHA-256 hex; an
address only while pending, 3 to 254 characters; `done_at` only once done). It makes
`pledges.email` nullable and adds `messages_author_idx`, for a person's messages.

Tests: `test/persistence/privacy.*` both stores on memory and Postgres, with their checks; the
campaigns, invitations, chat, tasks, submissions, settle-ups, projects and ledger contracts what an
export and an erasure read and change; `src/services/data-exports.test.ts`
the archive, one at a time, staleness, the email, the security log and deletion;
`src/services/money.test.ts` the golden export of a member whose project paid out;
`src/services/account.test.ts` deletion with and without messages, once, and Clerk's retries;
`src/services/contributions.test.ts` a cost refunded when a member deletes their account, the books
whole; `src/services/privacy-requests.test.ts` the same answer for any address, export, erasure,
a pledge past its deadline, bad links and email off; `src/services/applications.test.ts` and
`src/services/collection.test.ts` a deleted applicant and an erased backer;
`src/services/maintenance.test.ts` each sweep's cutoff, and the stores' contracts what each sweep
takes; `src/jobs/privacy.test.ts` the jobs and consumers; `src/infra/clerk-identity.test.ts`
Clerk's deletion; `src/http/routes/privacy.test.ts` the routes; `src/http/logs.test.ts` the logs;
and the route matrix's limits.

## 62. Observability (#59)

When money or messages get stuck, whoever runs Troupe should see it before users do, and know what
to do about it. #59 adds traces and metrics, error reports, a watch that alerts by email, a daily
money check, an operator's commands and [runbooks](runbooks/README.md)
([ADR 0042](adr/0042-observability-opt-in-errors-sent-without-an-sdk.md)). Each part that sends
anything is off until it is configured: without these settings nothing leaves the process, and logs
go to stdout as before.

| Variable                      | Turns on                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Traces and metrics, over OTLP/HTTP to `/v1/traces` and `/v1/metrics` under it                    |
| `OTEL_EXPORTER_OTLP_HEADERS`  | The collector's headers, such as its key: `key=value` pairs, values percent-encoded. Kept secret |
| `SENTRY_DSN`                  | Unexpected errors sent to Sentry, scrubbed                                                       |
| `OPS_EMAIL`                   | Alerts and the daily money check by email; without it, both are only logged                      |

Production refuses an `http` endpoint or DSN (§6). Any backend that takes OTLP over HTTP works;
none of this needs a paid plan.

### Traces

Spans follow async code through `AsyncLocalStorage`, so a request's queries and calls nest under
it. Each is named for what it did, never with a raw path, a query's values or a person's details:

| Span             | Kind     | Name                                        | Attributes                                                   |
| ---------------- | -------- | ------------------------------------------- | ------------------------------------------------------------ |
| A request        | server   | `GET /api/v1/projects/:projectId`, by route | method, route pattern and status; a 5xx fails it             |
| A tool call      | internal | `mcp.tool list_projects`                    | the tool                                                     |
| A job's attempt  | consumer | `job events.activity`                       | queue and attempt                                            |
| A query          | client   | `pg SELECT`                                 | the operation, and the text with its placeholders, no values |
| A call to Stripe | client   | `stripe.createTransfer`                     | the service; arguments and results are not recorded          |

- **One trace for a request and all it causes.** A unit records the current span's W3C
  `traceparent` on each event it appends (`outbox_events.trace_parent`), and the relay hands it to
  each consumer's job, a replay included. A job enqueued directly carries it in its payload, under
  `__traceparent`, which the queue takes out before the handler runs. So a request, its queries, the
  events it recorded and the jobs they caused are one trace (`test/tracing.pg.test.ts`).
- **Starting fresh.** A request's own `traceparent` header is ignored: requests come from the
  internet, so each starts its own trace. Schedules start their own. A query outside any span, such
  as the relay's polling or the pool's checks, starts none.
- **Failures.** A thrown error gives its span an `error.type`: a domain error's code, or the error's
  name. Only an unexpected one fails the span, as a refusal is an answer. Messages and stacks are
  never recorded.
- **Sending.** Spans go in batches, and metrics every minute, from each process as `troupe-api`,
  `troupe-worker` or `troupe-script`, in the `troupe` namespace. An attribute is cut at 2,000
  characters. A request's log line carries its trace's id, so a log line leads to its trace.

### Metrics

`METRICS` in `src/ports/telemetry.ts` lists each one with its kind, unit and meaning.

- **As things happen:** `http.server.request.duration`, by method, route and status;
  `troupe.jobs.runs`, by queue and outcome (`completed`, `retried` or `failed`), and
  `troupe.jobs.duration`; `troupe.mcp.tool.calls`, by tool and outcome (`ok`, `refused` or
  `failed`), from which a backend works out each tool's error rate.
- **Gauges, every five minutes:** `ops.watch` reads where things stand and sets one gauge for each
  line below. A queue whose failures have cleared is set to 0 once, then left out.

`OperatorService.status()` reads it all at once, and only reads:

| What                        | Counts                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| The outbox                  | Events not relayed yet, and how long the oldest has waited                               |
| Failed jobs                 | Jobs failed for good in the last 24 hours, by queue, and the latest 20 with their errors |
| Stripe's events             | Those not handled yet, how long the oldest has waited, and those failed                  |
| Transfers                   | Those held, how long the oldest has been, and those failed                               |
| Payouts awaiting approval   | Those proposed, and how long the oldest has waited                                       |
| Pledges whose charge failed | Those `payment_failed`                                                                   |
| Costs refunding             | Those giving back what their members paid, and since when                                |
| Costs near their deadline   | Those approved or being paid for, two days or less from their deadline                   |
| Settle-ups overdue          | Those declared over a week ago and not paid in                                           |
| Emails                      | Those failed in the last 24 hours, and addresses suppressed since for a bounce or spam   |
| Agents' tool calls          | The last 24 hours', by tool, with how many failed                                        |

### Alerts

`ops.watch` runs every five minutes wherever jobs run, one attempt each time. After setting the
gauges it checks each alert (`ALERTS` in `src/domain/system-status.ts`). Each that fires is logged
as a warning, `alert` with its id, detail and runbook. With `OPS_EMAIL`, it also queues
`ops.alert`, keyed by the alert and the day, so the same alert emails at most once a day. The
email, `ops-alert`, says "Troupe alert: <title>", why it fires and which runbook says what to do.

| Alert                   | Fires when                                                                 | Runbook                                                    |
| ----------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `outbox_lag`            | The oldest event not relayed has waited more than 5 minutes                | [outbox lag](runbooks/outbox-lag.md)                       |
| `jobs_failed`           | A job failed for good in the last 24 hours                                 | [failed jobs](runbooks/failed-jobs.md)                     |
| `webhooks_stuck`        | One of Stripe's events has waited more than 15 minutes, or failed          | [webhook failures](runbooks/webhook-failures.md)           |
| `transfers_stuck`       | A transfer failed, or one has been held for more than 14 days              | [stuck transfers](runbooks/stuck-transfers.md)             |
| `pledge_charges_failed` | A pledge's charge failed and its backer hasn't paid yet                    | [failed pledge charges](runbooks/failed-pledge-charges.md) |
| `refunds_stuck`         | A shared cost has been refunding for more than an hour                     | [failed refunds](runbooks/failed-refunds.md)               |
| `emails_failing`        | An email failed, or an address bounced or complained, in the last 24 hours | [email bounces](runbooks/email-bounces.md)                 |

`src/domain/system-status.test.ts` checks that every alert's runbook exists. An OTLP backend can
alert on the gauges too, for whoever wants something louder than an email.

### The daily money check

`ops.money-check` runs at 05:07 UTC, after the ledger's reconciliation at 04:23 (§47). It sums the
reconciliations of the 24 hours before it: payments checked, recorded late and mismatches. It reads
each transfer sent in that time back from Stripe, the first 200 (`MAX_CHECKED_TRANSFERS_A_DAY`),
and compares its amount, currency and what was reversed: `missing`, `amount_differs` or
`reversals_differ`. Then it adds the transfers held and failed now. It logs the counts and emails
`ops-money-check` to `OPS_EMAIL`, "all clear" or how many things to look at. Without Stripe it
checks the ledger alone.

It runs once, so it never emails twice: a check that fails is a failed job, which the watch reports,
and `pnpm ops:retry-job` runs it again, over the 24 hours before the retry.

### Error reports

With `SENTRY_DSN`, `SentryReporter` sends each unexpected error to Sentry, from five places:

| Source    | When                                                                                 | Where     |
| --------- | ------------------------------------------------------------------------------------ | --------- |
| `http`    | A request answered 500 `internal_error`                                              | Its route |
| `mcp`     | A tool call failed unexpectedly                                                      | Its tool  |
| `job`     | A job failed for good, reported from inside its span                                 | Its queue |
| `loop`    | A background loop, such as the outbox relay, failed for the first time in an outage  | Its name  |
| `process` | An error nothing caught: the process reports it, waits up to 2 seconds, then exits 1 | The event |

- **No SDK.** Troupe writes Sentry's envelope itself and posts it with `fetch`, so every field that
  leaves is one it chose: the error's type, its scrubbed message and stack, with paths relative to
  the app and the home folder as `~`; its causes, up to five; the environment, the process's role,
  the source and where; the request's or job's id; and the trace's id. Never a request, a header, a
  body, a user, an address, a host name or a variable's value.
- **Scrubbed.** `scrubText` (`src/infra/scrub.ts`) takes out of every message a URL's query and
  fragment, email addresses, credentials and keyed secrets (`password=…`, `"token": …`), keys of a
  known shape (`sk_test_…`, `whsec_…`, `re_…`, `sk-ant-…`, `trp_…`), ids, long runs of letters
  mixed with digits, such as a page's token, and IP addresses. Errors should hold none of these in
  the first place; this is the second line.
- **Never a flood.** At most 10 reports go a minute (`REPORTS_PER_MINUTE`), none while Sentry
  answers 429, for as long as it asks, and each send gives up after 5 seconds. Domain errors are
  answers, and are never sent. Without `SENTRY_DSN`, errors are only logged.

### The operator's commands

There is no admin route. `src/ops.ts` is a composition root of its own that runs as a `script`
process against the database `DATABASE_URL` names: it enqueues like the API, never works jobs, and
refuses memory data. The [runbooks](runbooks/README.md) say how to point it at the service.

| Command                            | Does                                                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm ops:status [--json]`         | Prints where things stand, a line a topic, then each alert that fires with its runbook                                      |
| `pnpm ops:retry-job <job id>`      | Gives a job that failed for good one more attempt; refuses one that didn't fail or was deleted                              |
| `pnpm ops:replay-event <event id>` | Sends a relayed event again to each consumer that hasn't processed it, in its trace; refuses one unknown or not relayed yet |

Each prints what it did and exits 0, or why it couldn't and exits 1; `node dist/ops.js` does the
same where the image runs. Consumers record what they process in the same unit as their changes
(§10), so a replay never applies an event twice.

### Not yet

- Nothing records bounces or complaints: no Resend webhook is connected, so
  `troupe.emails.suppressed` and that half of `emails_failing` stay at 0 until one is.
- Only Stripe's calls are traced, as #59 asked; Clerk's, Resend's and storage's are not.
- Logs stay where the host keeps them: nothing ships them elsewhere.

Migration `0057_observability` adds `outbox_events.trace_parent`, checked as a W3C `traceparent`.

Tests: `src/infra/telemetry.test.ts` spans, nesting, failures, metrics and the export over OTLP to a
local server; `src/infra/db/traced-client.test.ts` query spans, never a value;
`src/infra/traced.test.ts` Stripe's spans; `src/infra/job-runs.test.ts` a job's span, counts and
report; `src/http/middleware/tracing.test.ts` request spans by route, never the raw path;
`src/services/agent-calls.test.ts` tool spans, counts and reports; `src/services/events.test.ts`
the trace kept on an event; `test/tracing.pg.test.ts` one trace from a request through Postgres,
the outbox and a job; `src/infra/scrub.test.ts` scrubbing, with fast-check;
`src/infra/sentry.test.ts` the envelope, the limit and Sentry's 429, against a local server;
`src/infra/process-errors.test.ts` crashes; `src/infra/polling-loop.test.ts` one report an outage;
`src/domain/system-status.test.ts` the alerts, the report and their runbooks; `src/services/operator.test.ts` the status, gauges,
alerts, money check and replays; `src/jobs/operator.test.ts` the jobs; `src/ops.pg.test.ts` the
commands, run as an operator would; `src/config/env.test.ts` the settings;
`src/container.test.ts` that nothing is sent without them; and the stores' contracts on memory and
Postgres what the status reads.

## 63. Conventions

- TypeScript `~6.0` strict ESM (`nodenext`), with `noUncheckedIndexedAccess`.
- Tests sit next to the code (`*.test.ts`); cross-cutting tests live in `apps/api/test/`.
  Coverage must stay at or above 90% lines for `domain/` and `services/`, and 80% overall.
- One issue → one `feat/<n>-slug` branch → one pull request with a commit per layer → squash
  merge. See `CONTRIBUTING.md`.
- Every foreign key that cascades has an unconditional index leading with one of its columns, so
  deleting a parent never scans the child table. `test/schema.pg.test.ts` checks every table in
  the public schema with `cascadesWithoutIndex` (`test/support/schema.ts`), so a new table that
  breaks the rule fails CI. Foreign keys to people never cascade and need none, as people are
  anonymized, never deleted.
- Indexes for newest-first lists are ascending, read backwards (§23's Paging); Drizzle writes
  `.desc()` as `DESC NULLS LAST`, which `order by … desc` cannot read in order.
  `test/schema.pg.test.ts` refuses any descending index.

## 64. Decision records

| ADR                                                                           | Decision                                                   |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [0001](adr/0001-layered-architecture.md)                                      | Layered architecture                                       |
| [0002](adr/0002-money-in-cents-splits-in-basis-points.md)                     | Money in cents, splits in bps                              |
| [0003](adr/0003-unit-of-work-and-repository-contracts.md)                     | Unit of work and contract tests                            |
| [0004](adr/0004-idempotency-keys.md)                                          | Idempotency keys: claim, then store after                  |
| [0005](adr/0005-jobs-in-postgres.md)                                          | Background jobs in Postgres with pg-boss                   |
| [0006](adr/0006-outbox-numbering-at-relay-time.md)                            | Number outbox events at relay time                         |
| [0007](adr/0007-transactional-job-enqueue.md)                                 | Enqueue jobs in the unit's transaction                     |
| [0008](adr/0008-clerk-sessions-and-local-users.md)                            | Bearer Clerk sessions, local user records                  |
| [0009](adr/0009-clerk-webhooks-ordered-by-updated-at.md)                      | Clerk webhooks: mark once, apply if newer                  |
| [0010](adr/0010-one-permission-policy.md)                                     | One permission policy, checked in services                 |
| [0011](adr/0011-hashed-link-tokens.md)                                        | Hashed link tokens, kept out of URLs                       |
| [0012](adr/0012-agreements-frozen-in-the-accepting-unit.md)                   | Agreements frozen in the accepting unit                    |
| [0013](adr/0013-activity-keeps-the-event-audience.md)                         | Activity keeps its event's audience                        |
| [0014](adr/0014-fractional-ranks-for-board-order.md)                          | Fractional ranks for board order                           |
| [0015](adr/0015-realtime-reads-the-outbox.md)                                 | Realtime reads the outbox, woken by hints                  |
| [0016](adr/0016-files-go-straight-to-storage.md)                              | Files go straight to storage, then checked                 |
| [0017](adr/0017-notifications-per-person-decided-at-delivery.md)              | Notifications per person, decided at delivery              |
| [0018](adr/0018-personal-agent-tokens.md)                                     | Personal agent tokens, peppered, only at /mcp              |
| [0019](adr/0019-stateless-mcp-tools-call-services.md)                         | Stateless MCP; tools call services, audited                |
| [0020](adr/0020-task-numbers-from-a-counter-row.md)                           | Task numbers per project, from a counter row               |
| [0021](adr/0021-agents-propose-people-decide.md)                              | Agents propose tasks; people decide                        |
| [0022](adr/0022-agent-sessions-from-tool-calls.md)                            | Agent sessions come from tool calls                        |
| [0023](adr/0023-briefs-from-facts-worded-by-a-checked-writer.md)              | Briefs: Troupe's facts, a checked writer's words           |
| [0024](adr/0024-v0-on-free-plans.md)                                          | v0 on free plans: one process, explicit opt-outs           |
| [0025](adr/0025-page-tokens-in-the-path-stored-as-is.md)                      | Page tokens in the link's path, stored as is               |
| [0026](adr/0026-delivery-checks-read-fresh-hold-until-escalated.md)           | Delivery checks read fresh, held until escalated           |
| [0027](adr/0027-stripe-events-stored-then-handled-by-a-job.md)                | Stripe events stored first, then handled by a job          |
| [0028](adr/0028-ledger-mirrors-stripe-balance-transactions.md)                | The ledger mirrors Stripe's balance transactions           |
| [0029](adr/0029-payout-accounts-stripe-collects-troupe-keeps-status.md)       | Payout accounts: Stripe collects, Troupe keeps the status  |
| [0030](adr/0030-pledges-save-a-card-charged-at-the-deadline.md)               | Pledges save a card, charged at the deadline               |
| [0031](adr/0031-pledges-charged-by-a-sweep-each-payment-kept-first.md)        | Pledges charged by a sweep, each payment kept first        |
| [0032](adr/0032-funded-projects-cancelled-by-everyone-or-the-90-day-rule.md)  | Funded projects cancelled by everyone, or the 90-day rule  |
| [0033](adr/0033-shared-costs-approved-by-everyone-per-version.md)             | Shared costs approved by everyone, per version             |
| [0034](adr/0034-shares-paid-through-checkout-held-until-released.md)          | Shares paid through Checkout, held until released          |
| [0035](adr/0035-cost-money-released-per-share-or-refunded-less-fees.md)       | Cost money released per share, or refunded less fees       |
| [0036](adr/0036-payouts-approved-by-everyone-sent-by-jobs.md)                 | Payouts approved by everyone, sent by jobs                 |
| [0037](adr/0037-sales-only-once-done-through-troupes-own-prices.md)           | Sales only once done, through Troupe's own prices          |
| [0038](adr/0038-settle-ups-declared-monthly-paid-in-through-checkout.md)      | Settle-ups declared monthly, paid in through Checkout      |
| [0039](adr/0039-credits-made-when-a-project-ships-counted-from-the-ledger.md) | Credits made when a project ships, counted from the ledger |
| [0040](adr/0040-security-log-per-person-built-from-events.md)                 | A security log per person, built from events               |
| [0041](adr/0041-accounts-deleted-here-first-exports-kept-in-postgres.md)      | Accounts deleted here first, exports kept in Postgres      |
| [0042](adr/0042-observability-opt-in-errors-sent-without-an-sdk.md)           | Observability opt-in; errors sent without an SDK           |
| [0043](adr/0043-payout-accounts-made-with-accounts-v2-read-through-v1.md)     | Payout accounts made with Accounts v2, read through v1     |
| [0044](adr/0044-selling-any-time-the-page-is-open-refunded-on-cancel.md)      | Selling any time the page is open, refunded on cancel      |

## 65. The web app (#157)

`apps/web` is React on Vite, on port 5173. It talks to the API only through `@troupe/client`,
with TanStack Query for reads. It holds no keys and needs only the API's address
(`VITE_API_URL`, by default `http://localhost:4000`).

### Signing in

The web app starts by reading `GET /api/v1/meta` (§12) and signs people in the way it says:

- **Development sign-in:** a person switcher. Each request carries `X-Dev-User` with this tab's
  person.
  - The person is kept in `sessionStorage`, so each tab can be someone else.
  - A new tab starts as the person picked last.
  - Names used before are kept in `localStorage` (24 at most) and shown as buttons.
- **Clerk:** `ClerkProvider` starts with the publishable key from meta. The sign-in screen is
  Troupe's own, built on Clerk's hooks (`useSignIn`, `useSignUp`):
  - **Google or Apple:** `signIn.sso`. Clerk sends people back to `/sso-callback`, where
    `HandleSSOCallback` finishes the sign-in, or the new account.
  - **An email code:** the code goes out with `signIn.emailCode.sendCode`. When that address has no
    account (`form_identifier_not_found`), the same step makes one: `signUp.create` sends the
    code, and verifying it creates the account. There is no separate sign-up screen.
  - **After sign-in:** each request carries the session's token as a Bearer token.

Signed-out visitors to a signed-in page go to `/sign-in?next=<path>`, then come back. `next` is
only ever a path on this site (`safeNext`), so a link can't send anyone elsewhere after they sign
in.

### One person's data stays theirs

- **Cache keys:** every signed-in read's key starts with who is signed in
  (`['as', who, …]`). One person's answers never show for another, and switching back is
  immediate.
- **Remounting:** everything below the session remounts when the person changes, so nothing
  typed for one person carries over.
- **Signing out** clears the cache.
- **Retries:** reads that fail for a reason that could pass (no answer, 5xx or 429) are retried
  twice. Refusals are not.

### The look

- **Styles:** the prototype's stylesheet is carried over whole as `src/styles/prototype.css`.
  Screens use its classes and copy, and `src/styles/app.css` holds what only the web app needs.
- **Icons:** the prototype's Lucide icons are one `Icon` component.

### Tests

`src/**/*.test.ts` covers:

- the person switcher's store;
- which credentials go on a request in each mode (`src/api/clients.test.ts`);
- `safeNext`;
- problem handling and retries;
- Clerk's failure wording;
- money and date formatting.
