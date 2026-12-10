# 0042: Observability opt-in, errors sent without an SDK

- Status: accepted
- Issue: #59

## Context

Troupe moves money and messages through background jobs, Stripe's webhooks and an outbox. When one
of them sticks, a member waits for a transfer, a backer never hears that their card failed, or a
cost never refunds, and nobody may notice for days. #59 asks for traces, error reports, metrics
about the money, an operator's commands and runbooks, on free plans and with no paid vendor. Troupe
also holds personal data and secrets that must never reach a third party by way of a trace or an
error report.

## Decision

- **Opt-in by setting, vendor-neutral.** Traces and metrics use OpenTelemetry's SDK and go over
  OTLP/HTTP only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; error reports go to Sentry only when
  `SENTRY_DSN` is set. Without them nothing leaves the process, and a container test holds that.
- **Spans Troupe names itself.** No automatic instrumentation: requests, tool calls, jobs, queries
  and Stripe's calls each get a span named by a route pattern, a tool, a queue or an operation, with
  attributes chosen in code. A query span keeps its text with placeholders, never a value. A
  request's own `traceparent` is ignored.
- **One trace across the outbox.** An event keeps the `traceparent` of the unit that recorded it,
  and each job it causes continues that trace, so one request shows with everything it caused.
- **Error reports without Sentry's SDK.** Troupe builds Sentry's envelope itself and sends it with
  `fetch`: the error's type, its scrubbed message and stack, where it happened by Troupe's own names,
  and the request's, job's and trace's ids. Scrubbing is the second line, after errors that hold no
  personal data. At most 10 reports go a minute.
- **Business metrics from one read.** Every five minutes `ops.watch` reads where things stand,
  sets a gauge per measure, and checks the alerts. `pnpm ops:status` prints the same read.
- **Alerts by email, with runbooks in the repository.** An alert that fires is emailed to
  `OPS_EMAIL` at most once a day, naming the runbook that says what to do; a daily money check
  emails the day's ledger and transfers against Stripe.
- **Commands, not admin routes.** `ops:status`, `ops:retry-job` and `ops:replay-event` run in a
  checkout against the service's database.

## Alternatives considered

- **Sentry's SDK.** It captures request data, breadcrumbs and more by default, and brings its own
  OpenTelemetry setup, which would clash with Troupe's. Turning each part off is a list that grows
  with every release. An envelope of Troupe's own is short, and its tests see every field it sends.
- **OpenTelemetry's automatic instrumentation.** It records full URLs, which hold project pages'
  tokens, and can record headers and query values, unless each instrumentation is configured
  against it. Spans written by hand record only what Troupe chooses.
- **Counting business metrics as things happen,** such as one more held transfer each time one is
  held. Counts kept in each process drift with restarts and with several processes; a gauge read
  from the tables is right each time, and the same read serves `ops:status` and the alerts.
- **A paid APM or alerting service.** #59 needs none. Any OTLP backend can draw the gauges and alert
  on them too, and email reaches whoever runs Troupe without one.
- **Admin routes for the same commands.** Another authenticated surface on the internet, with roles
  to add and protect. The commands need the database's credentials, which an operator has anyway.
- **Continuing a caller's `traceparent`.** Requests come from the internet, so a caller could
  attach their requests to someone else's trace, or mark them not to be recorded.

## Consequences

- With nothing set, Troupe behaves as before: logs on stdout, nothing sent.
- A report in Sentry has no request or local variables; its request, job and trace ids lead to the
  logs and the trace.
- Queries inside a request or a job are spans, so traces are long; spans go in batches, and a full
  queue drops spans rather than slowing requests.
- An alert emails at most once a day; `pnpm ops:status` shows what fires now.
- Bounces and complaints are not counted until a Resend webhook records them.
- The money check reads at most 200 transfers a day back from Stripe, and says when it stopped
  short.
