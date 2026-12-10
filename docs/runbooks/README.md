# Runbooks

What to do when something in Troupe is stuck, failing or leaked (#59). Every five minutes the
`ops.watch` job reads where things stand and checks the alerts below. Each alert that fires is
logged as a warning (`alert`, with its id and runbook) and, with `OPS_EMAIL` set, emailed there at
most once a day, naming its runbook. [DESIGN §62](../DESIGN.md#62-observability-59) explains what
is watched and how.

| Runbook                                           | Alert                   | When it fires                                                              |
| ------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| [Outbox lag](outbox-lag.md)                       | `outbox_lag`            | An event has waited more than 5 minutes for the relay                      |
| [Failed jobs](failed-jobs.md)                     | `jobs_failed`           | A job failed for good in the last 24 hours                                 |
| [Webhook failures](webhook-failures.md)           | `webhooks_stuck`        | One of Stripe's events has waited more than 15 minutes, or failed          |
| [Stuck transfers](stuck-transfers.md)             | `transfers_stuck`       | A transfer failed, or one has been held for more than 14 days              |
| [Failed pledge charges](failed-pledge-charges.md) | `pledge_charges_failed` | A backer's charge failed and they haven't paid yet                         |
| [Failed refunds](failed-refunds.md)               | `refunds_stuck`         | A shared cost has been refunding for more than an hour                     |
| [Email bounces](email-bounces.md)                 | `emails_failing`        | An email failed, or an address bounced or complained, in the last 24 hours |
| [A leaked agent token](leaked-agent-token.md)     | none                    | Someone else may hold a member's `trp_…` token                             |
| [A leaked page link](leaked-page-link.md)         | none                    | A project's page link reached people it wasn't meant for                   |
| [A compromised account](compromised-account.md)   | none                    | Someone else may be signed in as a member                                  |

The daily money check (`ops.money-check`, at 05:07 UTC) emails `OPS_EMAIL` the day's ledger and
transfers checked against Stripe. [Webhook failures](webhook-failures.md) and
[stuck transfers](stuck-transfers.md) say what to do with what it finds.

## The commands

Run them in a checkout of the commit that is deployed, with the service's database in your shell.
Variables set in the shell win over the checkout's `.env`:

```bash
export DATABASE_URL='<the service DATABASE_URL>'
export DATABASE_URL_DIRECT='<the service DATABASE_URL_DIRECT>'
```

| Command                                                  | What it does                                                                                                               |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm ops:status`                               | Where things stand, then each alert that fires with its runbook. `--json` prints the same as JSON. It only reads           |
| `corepack pnpm ops:retry-job <job id>`                   | Gives a job that failed for good one more attempt, as soon as a worker is free. pg-boss keeps a failed job for 7 days      |
| `corepack pnpm ops:replay-event <event id>`              | Sends a relayed event again to each consumer that hasn't processed it. Relayed events are kept for 30 days                 |
| `corepack pnpm stripe:replay <evt_…> [--account acct_…]` | Runs a Stripe event's handlers again, reading it back from Stripe if Troupe never stored it. Needs `STRIPE_SECRET_KEY` too |

Each exits 0 once it has done what it says, and 1 with the reason when it couldn't. Where the
image runs, `node dist/ops.js status` and `node dist/stripe-replay.js evt_…` do the same.

The queries in these runbooks run in `psql "$DATABASE_URL"` or Neon's SQL editor. They leave out
people's email addresses and payment details: keep it that way. Each `update`, `insert` or
`delete` here skips the service's own checks and records no event, so it is a last resort, and
each says what it leaves out.
