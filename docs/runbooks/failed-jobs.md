# Failed jobs

**Alert:** `jobs_failed`, "Jobs failed". It fires when a job has failed for good in the last 24
hours, because its attempts ran out or it hit an error that is never retried.

## What it means

Background work runs as pg-boss jobs ([DESIGN §9](../DESIGN.md#9-background-jobs-7)). A job that
throws is retried with a growing pause, up to the attempts its kind allows: one for a schedule,
ten for sending a payout. After the last attempt it has failed for good, and pg-boss keeps it for
7 days. Its work didn't happen: an email wasn't sent, one consumer missed an event, or a transfer
wasn't sent.

Some work is picked up again by a sweep, so a failed job there is a delay, not a loss:

| Job                                                        | Picked up again by                                        |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| `payout.send`, `payout.reverse`                            | `payout.sweep`, every hour at 47 past                     |
| `pledge.charge`, `pledge.refund`                           | `campaign.sweep`, within the hour                         |
| `contribution.refund`, `cost.release`                      | `cost.sweep`, every hour at 53 past                       |
| A schedule (`*.sweep`, `ops.watch`, `ledger.reconcile`, …) | Its next run                                              |
| Anything else                                              | Nothing: it needs `ops:retry-job` once the cause is fixed |

## Look

1. `corepack pnpm ops:status`. `Failed jobs, last day:` counts them, then lists the latest 20 with
   their id, queue, when they failed and their last error.
2. The service's logs. Each failed attempt is logged with the job's name, id and attempt: a warning
   while retries remain, an error for the last. With `SENTRY_DSN` set, the last one is in Sentry
   with its trace, which shows the request or event that queued it.
3. Older ones, or more than 20:

   ```sql
   select id, name, completed_on, output->>'message' as error
   from pgboss.job
   where state = 'failed'
   order by completed_on desc
   limit 50;
   ```

## Fix

Fix the cause first: a job retried into the same error fails again. Then:

```bash
corepack pnpm ops:retry-job <job id>
```

It gives the job one more attempt, as soon as a worker is free. If that attempt fails, the job is
failed again, and can be retried again. Jobs are safe to run twice, so a retry never does the work
twice. It refuses a job that isn't failed, or one pg-boss deleted after 7 days.

What to do depends on the queue:

- **`events.<consumer>`:** one consumer missed one event. Retry the job, or send the event again to
  every consumer that hasn't processed it, with the event's id from the job:

  ```sql
  select data->>'eventId' as event_id from pgboss.job where id = '<job id>';
  ```

  ```bash
  corepack pnpm ops:replay-event <event id>
  ```

- **`email.send`:** see [email bounces](email-bounces.md). Retrying sends nothing: a failed email
  stays failed.
- **`stripe.event`:** see [webhook failures](webhook-failures.md), and run the event's handlers
  again with `stripe:replay`, which records how it ended.
- **`payout.send`, `payout.reverse`:** see [stuck transfers](stuck-transfers.md).
- **`pledge.charge`:** see [failed pledge charges](failed-pledge-charges.md).
- **`contribution.refund`, `pledge.refund`:** see [failed refunds](failed-refunds.md).
- **`ops.money-check`:** that day's report wasn't emailed. A retry checks the 24 hours before it
  runs, not the day the failed one would have.
- **`ops.alert`:** an alert's email wasn't sent; the alert is in the logs, and `ops:status` shows
  whether it still fires.

## Afterwards

A job retried successfully is no longer failed, so it leaves `ops:status` and stops counting
toward the alert. One that a sweep or its own next run took over stays failed, and keeps the alert
firing until 24 hours after it failed.
