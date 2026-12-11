# Deploy v0 on free plans

This guide puts Troupe's API online for friends to use, with three free plans: Render runs the
API, Neon holds the Postgres database, and a Clerk development instance signs people in. The
repository's `render.yaml` describes the service, so Render sets most of it up. Why it is shaped
this way: [ADR 0024](adr/0024-v0-on-free-plans.md) and
[DESIGN.md §34](DESIGN.md#34-first-deploy-32).

v0 sends no email and keeps no files. Owners copy each invitation's link from the app and send it
themselves, and people share links instead of uploading files. Both can be turned on later.

## Before you start

- Accounts on Render, Neon and Clerk. This guide uses only their free plans.
- Render connected to the GitHub repository, which stays private.
- Node 24 and Corepack on your computer, for the smoke test.

Secrets go only into Render's Dashboard. Never paste them into the repository, an issue or a chat.

## 1. The database (Neon)

Create a Neon project. Its connection details give two connection strings for the same database:

- **Pooled**: the host name contains `-pooler`. This is `DATABASE_URL`, for queries.
- **Direct**: the same host without `-pooler`. This is `DATABASE_URL_DIRECT`, for migrations, the
  job queue and realtime (`LISTEN`/`NOTIFY`), which need a connection of their own.

Paste both exactly as Neon gives them, query string included.

## 2. Sign-in (Clerk)

In the Clerk development instance, copy:

- the secret key (`sk_test_…`) for `CLERK_SECRET_KEY`
- the publishable key (`pk_test_…`) for `CLERK_PUBLISHABLE_KEY`

Then add a webhook endpoint at `https://troupe-api.onrender.com/api/webhooks/clerk` for the events
`user.created`, `user.updated` and `user.deleted`, and copy its signing secret (`whsec_…`) for
`CLERK_WEBHOOK_SIGNING_SECRET`. If Render gives the service another address in step 3, change the
endpoint's URL in Clerk, and update `CLERK_WEBHOOK_SIGNING_SECRET` if Clerk shows a new secret.

## 3. The service (Render)

In Render, choose **New**, then **Blueprint**, and pick the repository. Render reads `render.yaml`:
one free web service, `troupe-api`, built from the `Dockerfile`. It asks for the values the
Blueprint leaves out:

| Variable                       | Value                                                  |
| ------------------------------ | ------------------------------------------------------ |
| `DATABASE_URL`                 | Neon's pooled connection string                        |
| `DATABASE_URL_DIRECT`          | Neon's direct connection string                        |
| `WEB_ORIGIN`                   | The web app's origin, https; separate several by comma |
| `PUBLIC_API_URL`               | This service's URL: `https://troupe-api.onrender.com`  |
| `CLERK_SECRET_KEY`             | From step 2                                            |
| `CLERK_PUBLISHABLE_KEY`        | From step 2                                            |
| `CLERK_WEBHOOK_SIGNING_SECRET` | From step 2                                            |

Render generates `AGENT_TOKEN_PEPPER` itself. Agent tokens are kept as an HMAC keyed with it, so
never change it: a new one ends every agent token.

The first deploy builds the image, which takes a few minutes. When it starts, the API runs the
database migrations, then listens. The Blueprint sets `/readyz` as the health check: it answers
200 once the database answers. Later pushes to the branch Render deploys deploy once their CI
checks pass.

If the address Render shows differs from `https://troupe-api.onrender.com`, set `PUBLIC_API_URL`
to it in the service's **Environment** settings, and change Clerk's webhook endpoint to match.

## 4. Smoke test

From the repository, after each deploy:

```bash
corepack pnpm smoke --url https://troupe-api.onrender.com
```

Each check prints one line, and the command fails if any check fails. A sleeping service takes
about a minute to answer the first request, and the script waits up to two minutes for it.

To also check that Claude Code can connect, make an agent token in the web app and pass it in
`SMOKE_AGENT_TOKEN`. The script never prints it.

## 5. Count Render's proxies

The API takes each client's address from `X-Forwarded-For`, for its rate limits. A Render user
found that Render keeps a header the client sends and adds to it, so only entries added by
Render's own proxies can be trusted. The Blueprint trusts one, the last entry, which no client
can forge. If Render adds two, every caller seems to come from Render's edge and shares one
limit, so count them once:

1. In the service's **Environment** settings, add `LOG_LEVEL` with the value `debug`.
2. Find your own public address, for example on a "what is my IP" page.
3. Send a request with a made-up address in front:

   ```bash
   curl -H 'X-Forwarded-For: 203.0.113.7' https://troupe-api.onrender.com/healthz
   ```

4. In the service's logs, find the `client address` line for that request. `forwardedFor` shows
   the whole header, such as `203.0.113.7, <your address>, <another address>`.
5. If `clientAddress` is your own address, nothing changes. If your address is second from the
   right, set `TRUST_PROXY` to `2`, send the request again, and check that `clientAddress` is now
   your address. `203.0.113.7` must never be the client address.
6. Remove `LOG_LEVEL`. The debug log holds addresses, and is not needed day to day.

## What the free plan means

Render's free plan has these limits (render.com/docs/free):

- The service sleeps after 15 minutes without inbound traffic, and takes about a minute to wake.
- Each workspace gets 750 free instance hours a month, enough for one service that never sleeps.
- Render may restart a free service at any time, and its disk is wiped on every restart, so
  Troupe keeps nothing on it.
- Free services have no background workers and no pre-deploy command. So `RUN_WORKER=true` makes
  the API run the jobs too, and migrations run when the API starts.
- Outbound mail ports are blocked. Resend is reached over HTTPS, so email works once turned on.
- Render says free instances are not for production.

For Troupe this means:

- Jobs and schedules run only while the service is awake. A project's daily brief is written in
  its morning only if the service is up then. Expired invitations are marked, and cleanups run,
  once it wakes.
- Realtime streams end when the service sleeps, and the web app reconnects when it is used again.
- The first request after a quiet spell waits about a minute.

## Turn features on later

- **Email**: verify a sending domain in Resend. Then set `EMAIL_FROM` on that domain and
  `RESEND_API_KEY`, and remove `EMAIL_MODE`, whose production default is `resend`.
- **File uploads**: create an S3-compatible bucket, such as R2, whose CORS lets the web app's
  origin `PUT` with `Content-Type` ([DESIGN.md §26](DESIGN.md#26-files-and-links-24)). Set
  `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`, and
  remove `STORAGE_DRIVER`.
- **Faster sign-in checks**: set `CLERK_JWT_KEY` to the instance's JWT public key, so sessions are
  checked without fetching keys from Clerk.
- **Daily briefs worded by Claude**: set `ANTHROPIC_API_KEY`. Each brief is then a paid API call.
  Without it, briefs use templates.
- **Alerts and the daily money check**: set `OPS_EMAIL` to the address they go to, with email on.
  Without it they are only logged. [The runbooks](runbooks/README.md) say what to do about each
  alert. Like every schedule on the free plan, the watch and the check run only while the service
  is awake.
- **Traces and metrics**: set `OTEL_EXPORTER_OTLP_ENDPOINT` to an OTLP/HTTP backend's https base
  URL, and its key in `OTEL_EXPORTER_OTLP_HEADERS`, such as `Authorization=Basic%20<token>`.
- **Error reports**: create a project on Sentry's free plan and set `SENTRY_DSN` to its DSN.
  Reports are scrubbed and hold no request or user ([DESIGN.md §62](DESIGN.md#62-observability-59)).
- **Payments (Stripe, test mode only)**: set `STRIPE_SECRET_KEY` to the account's test-mode secret
  key, `sk_test_…`; live and restricted keys are refused. In Stripe's Dashboard, in test mode, add
  a webhook endpoint for events on your account, at
  `https://troupe-api.onrender.com/api/webhooks/stripe`, listening to `payment_intent.succeeded`,
  `charge.refunded`, `charge.refund.updated` and the five `charge.dispute.*` events
  ([DESIGN.md §46](DESIGN.md#46-stripes-webhooks-36)), to `checkout.session.completed` and
  `checkout.session.expired` for backers' pledges ([DESIGN.md §49](DESIGN.md#49-backing-97)),
  to `payment_intent.payment_failed` for charging them at the deadline
  ([DESIGN.md §50](DESIGN.md#50-charging-pledges-98)), and to
  `checkout.session.async_payment_succeeded` for members' shares of costs
  ([DESIGN.md §53](DESIGN.md#53-collecting-shares-43)), and to `transfer.created`,
  `transfer.updated` and `transfer.reversed` for payouts
  ([DESIGN.md §55](DESIGN.md#55-payouts-40)), and set `STRIPE_WEBHOOK_SECRET` to its
  signing secret. Stripe sends backers back to the project's page on the first `WEB_ORIGIN`, and
  to `/pledges` once they pay a pledge whose charge failed; members who pay a share go back to
  the cost, `/projects/{projectId}/costs/{costId}`. For members' payout accounts
  ([DESIGN.md §48](DESIGN.md#48-payout-accounts-37)), turn on Connect in test mode and fill in
  the platform's profile and branding, which Stripe's onboarding pages show members. Troupe makes
  their accounts with Stripe's Accounts v2, which a new platform must use. Then add a second
  endpoint, for events on connected accounts (snapshot events, not thin ones), at
  `https://troupe-api.onrender.com/api/webhooks/stripe/connect`, listening to `account.updated`,
  which accounts made with v2 still send, and set `STRIPE_CONNECT_WEBHOOK_SECRET` to its signing
  secret; until then the API warns at start that it is missing. Stripe sends members back to `/settings/payouts` on the first `WEB_ORIGIN`.
  Releasing a shared cost's money to its buyer
  ([DESIGN.md §54](DESIGN.md#54-releasing-or-refunding-costs-44)) transfers it to these accounts,
  and needs no other event.
  A sleeping service takes longer to wake than Stripe waits, so an event sent while it sleeps
  arrives on Stripe's retry.

`.env.example` documents every variable.

To run a Stripe event's handlers again, for example once a failing one is fixed, set the service's
`DATABASE_URL`, `DATABASE_URL_DIRECT` and `STRIPE_SECRET_KEY` in your shell, in a checkout of the
deployed commit, and run `corepack pnpm stripe:replay evt_…` (with `--account acct_…` for an
event on a connected account that Troupe never stored).

## Rolling back

Render can roll back to an earlier deploy; on the free plan, one of the two before the current
one. A rollback does not undo database migrations, so the earlier build runs against the newer
schema. Roll back past a migration only if it changed nothing that build uses.
