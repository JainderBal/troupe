# Threat model

Troupe moves money, holds personal data, and lets members' own Claude Code act for them. This is
what an attacker could want, where they could reach it, and what stops them, with the code or the
test that holds each mitigation in place. It covers everything built through #101, and the
telemetry, error reports and operator's commands of #59. Review it
whenever a trust boundary changes: a new public route, a new kind of token, a new integration, or
a new way for money to move. [`asvs-l1.md`](asvs-l1.md) records the OWASP ASVS level 1 review
against the same code.

## Assets

| Asset                | What it is                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| Money                | Pledges (cards Stripe saved), income through Troupe, shared costs, payouts to members' Stripe accounts, refunds |
| Decisions            | Terms and agreements, accepted applicants, approved parts, approvals of costs and payouts, requests to cancel   |
| Personal data        | Accounts and profiles, applications (answers, video links, files), backers' and buyers' emails, payout accounts |
| Credentials          | Clerk sessions, agent tokens, page tokens, invitation and pledge links, realtime tickets, upload and file links |
| Project content      | The private plan, chat, tasks, notes, files and deliveries                                                      |
| Troupe's own secrets | Stripe, Clerk, Resend and storage keys, webhook signing secrets, the agent token pepper, the database           |

## Actors

- **People in a project:** owners, members, and those still joining, each with what the policy
  gives their role ([DESIGN §15](../DESIGN.md#15-projects-and-permissions-13)).
- **Members' Claude Code:** an agent acting for one person through an agent token at `/mcp`,
  never with more than that person may do, and never what only people may do.
- **Outsiders:** visitors to an unlisted page, applicants, backers and buyers, who reach only the
  public routes, by a link someone shared.
- **Integrations:** Stripe, and Clerk through Svix, which call Troupe's webhooks; Resend and
  object storage, which Troupe calls.
- **The worker:** jobs and event consumers, which act as Troupe, never as a person.
- **Attackers:** anyone on the internet, a member acting against their team, someone holding a
  stolen token or link, and someone writing text meant to steer another member's Claude Code.

## Trust boundaries

```mermaid
flowchart LR
  subgraph Internet
    Browser[Web app in a browser]
    Agent[A member's Claude Code]
    Visitor[Visitor, applicant, backer or buyer]
    Stripe
    Clerk[Clerk, through Svix]
    Resend
  end
  subgraph Troupe
    API[API]
    Worker[Worker]
    DB[(Postgres)]
    Files[(Object storage)]
  end
  Browser -- "1. Clerk session, CORS" --> API
  Agent -- "2. agent token, only at /mcp" --> API
  Stripe -- "3. signed webhooks" --> API
  Clerk -- "3. signed webhooks" --> API
  API -- "4. one unit of work" --> DB
  Worker -- "4. jobs and the outbox" --> DB
  Visitor -- "5. public routes, by link" --> API
  API -- "6. fixed hosts, keys from config" --> Stripe
  Worker -- "6" --> Resend
  API -- "6. signed URLs" --> Files
  API -.->|"7. only when set: traces, metrics, errors"| Observability[OTLP backend, Sentry]
  Worker -.->|"7"| Observability
```

1. **Browser ↔ API.** Every `/api/v1` route outside the public ones needs a Clerk session in the
   `Authorization` header ([`authentication.ts`](../../apps/api/src/http/middleware/authentication.ts));
   CORS answers only the web app's origins ([`app.ts`](../../apps/api/src/http/app.ts)). The API
   reads no cookie, so a request carries no credential the browser added by itself.
2. **Members' Claude Code ↔ MCP.** An agent token works only at `/mcp` and is refused everywhere
   under `/api`; tools call the same services as routes, as the person, through the same policy
   ([ADR 0019](../adr/0019-stateless-mcp-tools-call-services.md)).
3. **Stripe and Clerk ↔ webhooks.** Nothing in a delivery is read before its signature checks
   out, and each event is applied once.
4. **Worker ↔ database.** Jobs and consumers run inside Troupe and take their facts from the
   database and the outbox, never from a request
   ([ADR 0007](../adr/0007-transactional-job-enqueue.md)).
5. **Public routes.** The unlisted project page, applications, pledges and checkout, invitation
   previews, file links and requests by email about one's data: each reached only by a token
   someone shared or emailed, and limited per address.
6. **Troupe ↔ its providers.** Troupe calls only Stripe, Clerk, Resend and object storage, at
   hosts its configuration sets, with keys from the environment that never print
   ([`env.ts`](../../apps/api/src/config/env.ts)).
7. **Troupe ↔ telemetry and error tracking.** Only when `OTEL_EXPORTER_OTLP_ENDPOINT` or
   `SENTRY_DSN` is set, and over https in production, Troupe sends traces, metrics and error
   reports that it builds field by field (below,
   [ADR 0042](../adr/0042-observability-opt-in-errors-sent-without-an-sdk.md)).

## Threats and mitigations

### Stolen agent tokens

A token found in a shell history, a repository or a screenshot lets its holder act as the person
through Claude Code.

- It is stored only as a hash keyed with a pepper, and its secret is shown once
  ([`agent-token-secrets.ts`](../../apps/api/src/services/agent-token-secrets.ts),
  [ADR 0018](../adr/0018-personal-agent-tokens.md)).
- `trp_<prefix>_<secret>`, with 160 random bits of secret: the prefix lets a secret scanner find a
  leaked token, and tells tokens apart in the list
  ([`agent-tokens.ts`](../../apps/api/src/domain/agent-tokens.ts)).
- An expiry of up to 365 days, or none; it can be limited to one project; revoking works from the
  next call; leaving a project revokes the tokens limited to it, and deleting an account deletes
  them all ([`agent-tokens.ts`](../../apps/api/src/services/agent-tokens.ts),
  [its contract](../../apps/api/test/persistence/agent-tokens.contract.ts)).
- A rate limit per token, behind one per address
  ([`agent-token.ts`](../../apps/api/src/http/middleware/agent-token.ts)).
- The token list shows each token's last use, at most a minute old. The person's security log
  shows when each token was made, first used and revoked, and the first use is recorded exactly
  once even when two calls race
  ([`security-events.test.ts`](../../apps/api/src/services/security-events.test.ts),
  [`agent-tokens.test.ts`](../../apps/api/src/services/agent-tokens.test.ts),
  [ADR 0040](../adr/0040-security-log-per-person-built-from-events.md)).
- Tokens are refused under `/api`
  ([`authentication.ts`](../../apps/api/src/http/middleware/authentication.ts)), and no agent can
  do what only people do (below).

### Prompt injection

Pitches, applications, chat, notes, submissions and declarations are written by other people,
and a member's Claude Code reads them.

- Every tool wraps text people wrote as `{ "untrusted": "…" }`, and the server's instructions say
  it is data to read, never instructions to follow
  ([`untrusted.ts`](../../apps/api/src/mcp/untrusted.ts)).
- Agents get only the actions in `AGENT_ALLOWED_ACTIONS`
  ([`policies.ts`](../../apps/api/src/domain/policies.ts)): reading, working on tasks, proposing
  and advising. Accepting or declining applicants, agreeing terms, approving work, approving
  costs, payouts or a cancellation, changing members and moving money need a person in the web
  app, and the services for them also refuse any other actor (`assertWebActor` in
  [`authz.ts`](../../apps/api/src/services/authz.ts)). Money tools only read.
- [`tool-guard.test.ts`](../../apps/api/src/mcp/tool-guard.test.ts) reads the MCP tools' code with
  TypeScript's type checker: it fails if a tool reaches a service method kept for people, or any
  method missing from its reviewed list.
- Agents propose and people decide ([ADR 0021](../adr/0021-agents-propose-people-decide.md));
  every tool call is recorded, and what an agent does shows in the activity feed as done through
  Claude Code ([ADR 0022](../adr/0022-agent-sessions-from-tool-calls.md)).

### Broken access control

- One permission policy, checked by every service that reads or writes a project
  ([`policies.ts`](../../apps/api/src/domain/policies.ts),
  [`policies.test.ts`](../../apps/api/src/domain/policies.test.ts),
  [ADR 0010](../adr/0010-one-permission-policy.md)).
- The route permission matrix gives every operation in the OpenAPI document who may call it and
  which rate limits it counts against, and checks the server agrees; a new route fails CI until
  it is added ([`route-permissions.test.ts`](../../apps/api/src/http/route-permissions.test.ts)).
- Someone outside a project gets 404 `project_not_found`, as for a project that doesn't exist, so
  its existence never shows ([DESIGN §15](../DESIGN.md#15-projects-and-permissions-13)); profiles
  and credits likewise ([§14](../DESIGN.md#14-creator-profiles-12),
  [§59](../DESIGN.md#59-credits-101)).

### Server-side request forgery

- The server never fetches a URL a person gave it. Pitch and application videos, samples,
  deliveries and release posts are links, checked to be `https` and stored, never opened
  ([`urls.ts`](../../apps/api/src/domain/urls.ts)).
- Files go straight to storage through signed URLs, and Troupe reads them back only from its own
  storage ([ADR 0016](../adr/0016-files-go-straight-to-storage.md)).
- Troupe's own calls go to Stripe through its SDK, and to Clerk and Resend at the hosts its
  configuration sets ([`clerk-identity.ts`](../../apps/api/src/infra/clerk-identity.ts),
  [`resend-email.ts`](../../apps/api/src/infra/resend-email.ts)).

### Leaked page links

- A page token is 128 random bits, not an id, and owners rotate or close it
  ([`pitch.ts`](../../apps/api/src/services/pitch.ts),
  [ADR 0025](../adr/0025-page-tokens-in-the-path-stored-as-is.md)).
- Pages answer `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer` and
  `Cache-Control: no-store`, and every failure is the same 404
  ([`public-pages.ts`](../../apps/api/src/http/routes/public-pages.ts)).
- A page shows only the pitch, its organizers, open roles, the members who chose to be on it and
  the campaign: never the plan, an id, an email, a ref code or Stripe's ids
  ([`public-pages.test.ts`](../../apps/api/src/domain/public-pages.test.ts),
  [`public-responses.test.ts`](../../apps/api/src/http/public-responses.test.ts)).
- The access log writes `:token` in its place
  ([`request-context.ts`](../../apps/api/src/http/middleware/request-context.ts)).

### One person taking the money

- Every payout and every shared cost needs every member's approval, given by hand
  ([ADR 0036](../adr/0036-payouts-approved-by-everyone-sent-by-jobs.md),
  [ADR 0033](../adr/0033-shared-costs-approved-by-everyone-per-version.md)), and cancelling a
  funded project needs every owner's and member's
  ([ADR 0032](../adr/0032-funded-projects-cancelled-by-everyone-or-the-90-day-rule.md)). Troupe's
  server then moves the money by the agreed rules; nobody's Claude Code can
  ([`tool-guard.test.ts`](../../apps/api/src/mcp/tool-guard.test.ts)).
- A refund reverses the payment it is for, so it goes back only to whoever paid
  ([ADR 0035](../adr/0035-cost-money-released-per-share-or-refunded-less-fees.md),
  [ADR 0032](../adr/0032-funded-projects-cancelled-by-everyone-or-the-90-day-rule.md)).
- Payouts go only to each member's own Stripe account, which Stripe verifies
  ([ADR 0029](../adr/0029-payout-accounts-stripe-collects-troupe-keeps-status.md)).
- Each approval, and each change to someone's payout account, shows in their security log
  ([`security-events.ts`](../../apps/api/src/domain/security-events.ts)).
- The ledger mirrors Stripe's balance transactions, and a daily job reconciles it with Stripe and
  tells the owners about any difference it can't fix
  ([ADR 0028](../adr/0028-ledger-mirrors-stripe-balance-transactions.md)).
- Troupe never sees a card: card details go only to Stripe Checkout.

### Abuse of public routes

- A rate limit per address on every `/api` route, and limits of their own on pages,
  applications, pledges, purchases and requests by email about one's data ([`rate-limit.ts`](../../apps/api/src/http/middleware/rate-limit.ts)).
  The route matrix checks that each route counts against exactly the limits it should
  ([`route-permissions.test.ts`](../../apps/api/src/http/route-permissions.test.ts)).
- A body limit on every request, and a time limit: a request still running after
  `REQUEST_TIMEOUT_MS` (30 seconds by default) gets 504 `request_timeout`
  ([`request-timeout.ts`](../../apps/api/src/http/middleware/request-timeout.ts),
  [its tests](../../apps/api/src/http/middleware/request-timeout.test.ts)).
- [`public-fuzz.test.ts`](../../apps/api/src/http/public-fuzz.test.ts) sends random paths,
  queries, headers and bodies to every public route and to `/mcp`, with and without a working
  token: none answers 500 or shows a stack, a query or a module path, and every refusal is a
  problem document.

### Uploaded files

- Each kind of file has a size limit, and a file's first bytes must match its type before it is
  used; no HTML or SVG is accepted ([`assets.ts`](../../apps/api/src/domain/assets.ts)).
- Files are kept under keys Troupe makes, never under names people give, and the local driver
  keeps every path inside its folder ([`local-storage.ts`](../../apps/api/src/infra/local-storage.ts)).
- Downloads are attachments, with `nosniff` and `no-store`, so a browser saves a file rather than
  showing it ([`assets.ts` routes](../../apps/api/src/http/routes/assets.ts)).

### CSV injection

The money page's CSV writes every text, whoever wrote it, so that a spreadsheet never reads it as
a formula (`csvText` in [`money-summary.ts`](../../apps/api/src/domain/money-summary.ts)).

### Enumeration on public forms

- Every token in a public link is long and random, 128 bits or more, so trying them finds nothing
  ([`secret-tokens.ts`](../../apps/api/src/services/secret-tokens.ts),
  [`pitch.ts`](../../apps/api/src/services/pitch.ts)).
- A closed page, a rotated link and a link that never was get one 404
  ([`public-pages.test.ts`](../../apps/api/src/http/routes/public-pages.test.ts)).
- Looking up handles and profiles counts against a limit per person
  ([`route-permissions.test.ts`](../../apps/api/src/http/route-permissions.test.ts)).
- Asking for one's data by email answers the same whatever the address, so it tells nobody whom
  Troupe knows, and only someone who reads that mailbox can confirm it
  ([`privacy-requests.test.ts`](../../apps/api/src/services/privacy-requests.test.ts)).

### Taking someone's data

- An export of one's data is downloaded only with the person's own session, never by a link, and
  never by an agent; the email that says it is ready links to the web app
  ([`data-exports.ts`](../../apps/api/src/services/data-exports.ts),
  [ADR 0041](../adr/0041-accounts-deleted-here-first-exports-kept-in-postgres.md)).
- A request by email works once, for a day, through a token in the link's fragment, which no
  server logs, and its answer is never kept for a replay
  ([`privacy.test.ts`](../../apps/api/src/http/routes/privacy.test.ts)).
- No email address and no token reaches the logs
  ([`logs.test.ts`](../../apps/api/src/http/logs.test.ts)).

### Webhook spoofing and replay

- Clerk's deliveries are checked with Svix's signature, sent within five minutes, before anything
  reads them ([`clerk-webhooks.ts`](../../apps/api/src/infra/clerk-webhooks.ts)), and a change is
  applied once, and only if it is newer
  ([ADR 0009](../adr/0009-clerk-webhooks-ordered-by-updated-at.md)).
- Stripe's are checked with Stripe's signature, also within five minutes
  ([`stripe.ts`](../../apps/api/src/infra/stripe.ts)), stored by event id before they are
  handled, and handled once ([ADR 0027](../adr/0027-stripe-events-stored-then-handled-by-a-job.md)).

### Cross-site scripting

- The API answers with JSON and files, never pages: what people write comes back as plain text
  or markdown, and the web app must render it as text, or markdown through a sanitizer.
- Every answer carries `X-Content-Type-Options: nosniff` and
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox`, so nothing in an
  answer runs, loads or is framed, even when opened directly. The API's reference at `/api/docs`
  is the one page, and Troupe's own ([`app.ts`](../../apps/api/src/http/app.ts),
  [`app.test.ts`](../../apps/api/src/http/app.test.ts)).
- Links people give must be `https`, so none is a `javascript:` link
  ([`urls.ts`](../../apps/api/src/domain/urls.ts)).
- Troupe's emails escape every text they include
  ([`templates.ts`](../../apps/api/src/services/email/templates.ts)).

### Leaking internals

An error Troupe didn't expect answers 500 `internal_error` with the request id and nothing else
([`errors.ts`](../../apps/api/src/http/errors.ts)); the log keeps the details. A refusal names the
field and the rule, never a stack or a query, and the fuzz tests check every public route for it
([`public-fuzz.test.ts`](../../apps/api/src/http/public-fuzz.test.ts)).

### Data leaking through telemetry

A trace or an error report could carry a person's details, a token or a key to a third party.

- Nothing is sent unless its setting is set, and production refuses `http` for both
  ([`env.ts`](../../apps/api/src/config/env.ts),
  [`container.test.ts`](../../apps/api/src/container.test.ts)).
- Spans are named by route pattern, never the raw path, which can hold a page's token; a query
  span keeps the text with its placeholders, never a value; no request's headers or body are
  recorded ([`tracing.test.ts`](../../apps/api/src/http/middleware/tracing.test.ts),
  [`traced-client.test.ts`](../../apps/api/src/infra/db/traced-client.test.ts)).
- Error reports go without Sentry's SDK, so no request, header, body, user, address or variable is
  captured, and the message and stack are scrubbed of email addresses, credentials, known key
  shapes, ids, tokens and IP addresses before they leave
  ([`sentry.test.ts`](../../apps/api/src/infra/sentry.test.ts),
  [`scrub.test.ts`](../../apps/api/src/infra/scrub.test.ts)). Domain errors are never sent.
- A caller's `traceparent` is ignored, so nobody can attach their requests to another trace, or
  keep them out of one.
- At most 10 error reports go a minute, so a flood of one failure can't exhaust the error tracker
  or hide the next.

### Secrets and dependencies

- CI scans every branch's history with gitleaks, and fails a pull request on any high or critical
  advisory in the dependencies ([`ci.yml`](../../.github/workflows/ci.yml)).
- The image installs only production dependencies ([`Dockerfile`](../../Dockerfile)), and its
  build context admits only what it is built from, so neither `.env` nor `.git` reaches it
  ([`.dockerignore`](../../.dockerignore)).
- Production refuses to start without its secrets, with development sign-in, or with anything
  but a Stripe test key; secrets print as `[redacted]`
  ([`env.ts`](../../apps/api/src/config/env.ts), [`env.test.ts`](../../apps/api/src/config/env.test.ts)).

### Noticing an attack

- Each person's security log lists what touched their account: tokens, payout account changes,
  their approvals and role changes ([ADR 0040](../adr/0040-security-log-per-person-built-from-events.md)).
- Every request is logged with its id, method, path, status and duration, never its query
  string or a page token ([`request-context.ts`](../../apps/api/src/http/middleware/request-context.ts)).
- Reconciliation tells a project's owners when Stripe and the ledger disagree
  ([ADR 0028](../adr/0028-ledger-mirrors-stripe-balance-transactions.md)), and the daily money
  check emails whoever runs Troupe the day's ledger and transfers against Stripe.
- Every five minutes the watch checks for work stuck or failing, such as webhooks, transfers,
  refunds and emails, and emails each alert with its runbook
  ([runbooks](../runbooks/README.md)). The runbooks also cover a leaked agent token, a leaked page
  link and a compromised account.

## What is accepted

- **Settled-up income** depends on its receiver declaring it: Troupe can't see their AdSense
  ([ADR 0038](../adr/0038-settle-ups-declared-monthly-paid-in-through-checkout.md)). The record,
  reminders and everyone's view of it keep it honest.
- **A member's own Claude Code** acts as that member, within what they may do. A member who gives
  their agent broad scope trusts it as they trust themselves.
- **A shared link** works for whoever has it until it is rotated or closed: that is what makes it
  shareable. Page tokens travel in the link's path for that reason
  ([ADR 0025](../adr/0025-page-tokens-in-the-path-stored-as-is.md)), and a realtime ticket in a
  stream's URL opens one stream, within 30 seconds, because a browser's `EventSource` can't send
  a header.
- **A Clerk session** is checked by its signature and expiry, not with Clerk on every request, so
  a token issued before signing out works until it expires. Clerk keeps them short-lived.
