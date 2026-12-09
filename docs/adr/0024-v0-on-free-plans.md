# 0024: v0 runs on free plans, as one process with explicit opt-outs

- Status: accepted
- Issue: #32

## Context

Friends should use Troupe before payments exist (#32), on plans that cost nothing: Render for the
API, Neon for Postgres and a Clerk development instance for sign-in. Jainder creates the accounts
and holds the secrets.

Render's free web services have no background workers and no pre-deploy command, sleep after 15
minutes without traffic, and keep nothing on disk. Troupe needs a worker for its jobs (§9), ran
migrations at start already (§7), and refused to start in production without a verified email
sender and an S3 bucket, neither of which v0 has yet.

Behind Render, the API reads client addresses from `X-Forwarded-For` for its rate limits. It
trusted the first entry, which Render staff said in 2021 is the client. A Render user found in
2024 that Render keeps a header the client sends and appends to it, so the first entry is
whatever the client wrote.

## Decision

- **One image, one process.** A multi-stage `Dockerfile` builds the API; it runs as the `node`
  user with production dependencies only, and no secret enters a layer. `RUN_WORKER=true` makes
  the API run the worker's jobs and schedules itself. Migrations stay at start, under the
  advisory lock, now proven with two instances starting together.
- **Explicit opt-outs, never silent ones.** `EMAIL_MODE=disabled` and `STORAGE_DRIVER=none`
  must be set on purpose, and the API warns about each at start. Production still refuses the
  unsafe stand-ins: emails in the log, and files on a disk that is wiped. With email off, owners
  get each invitation's link in the response, marked `no-store`; only the invited address can
  claim it. Without storage, uploads answer 503 `storage_not_configured`, a new `Unavailable`
  error: nothing failed, so a retry will not help.
- **The Blueprint holds settings only.** `render.yaml` writes the five non-secret settings. Render
  asks for every secret in its Dashboard and generates the agent-token pepper. A test keeps it
  that way.
- **Count the proxies.** `TRUST_PROXY` says how many proxies append to `X-Forwarded-For`, and
  the client is that many entries from the right. The Blueprint trusts one; the operator counts
  Render's from one debug-level log line and raises it if there are two.
- **Smoke test every deploy.** `pnpm smoke --url` checks a running API with requests that need no
  account, waiting while a free service wakes. CI runs it against the image it builds.

## Alternatives

- **A worker service.** Render's free plan has none. `RUN_WORKER` goes when there is a paid one.
- **Keep email and storage required.** v0 would wait for a domain and a bucket that friends do
  not need to try it.
- **Log emails in production, or keep files on the service's disk.** Addresses and invitation
  links would sit in logs, and files would vanish on every restart.
- **Trust the first `X-Forwarded-For` entry.** Anyone could pick the address their requests
  count against. Reading a header such as `CF-Connecting-IP` was left out too: Render does not
  document it.
- **Keep the service awake with a scheduled ping.** v0 can wait a minute on the first visit.

## Consequences

- Jobs and schedules run only while the service is awake: briefs, expiries and cleanups run late
  or not at all on quiet days. Realtime streams end when it sleeps, and the web app reconnects.
- If Render's edge appends two entries, rate limits group callers by edge until the operator sets
  `TRUST_PROXY=2`.
- `docs/deploy.md` is the operator's guide: the accounts, the values to paste, the smoke test,
  counting proxies, the free plan's limits and how to turn email and uploads on.
- Production readiness (#60) undoes these choices: a paid instance that does not sleep, a
  separate worker, email and storage on, and Clerk's production instance.
