# Outbox lag

**Alert:** `outbox_lag`, "Events are waiting for the relay". It fires when the oldest event not yet
relayed has waited more than 5 minutes (`OUTBOX_LAG_LIMIT_MS`).

## What it means

Each change other parts of Troupe need to hear about records an event in `outbox_events`, in the
same transaction as the change ([DESIGN §10](../DESIGN.md#10-domain-events-and-the-outbox-8)).
The relay numbers the events and queues one job per consumer: the activity feed, notifications,
the security log and the rest. It runs where jobs run (the worker, or the API with
`RUN_WORKER=true`). Postgres's `NOTIFY` wakes it when a change commits, and it looks every 5
seconds anyway, so an event normally waits under a second.

An event that waits for minutes means the relay isn't running, or every pass it makes fails. The
change itself is saved, but nobody hears about it yet: no activity, notification, email or realtime
update.

## Look

1. `corepack pnpm ops:status`. The `Outbox:` line says how many events wait, and for how long.
2. Is anything running jobs? On Render's free plan the API runs them, and it sleeps after 15
   minutes without a request. A request wakes it, and the relay catches up as it starts.
3. The service's logs. `polling loop round failed` with `loop: outbox relay` gives the error each
   failed pass hit. With `SENTRY_DSN` set, the first failure of each outage is in Sentry, with its
   trace.
4. The oldest events waiting:

   ```sql
   select id, type, project_id, occurred_at, sequenced_at
   from outbox_events
   where relayed_at is null
   order by occurred_at
   limit 20;
   ```

   Events with a `sequenced_at` were numbered by a pass that died before it marked them relayed.
   The next pass finds them, keeps their numbers and queues them again; the jobs' keys refuse
   duplicates.

5. A pass holds an advisory lock while it runs, so one stuck in a long transaction holds up every
   other:

   ```sql
   select pid, state, now() - xact_start as running, left(query, 80) as query
   from pg_stat_activity
   where datname = current_database() and xact_start is not null
   order by xact_start
   limit 10;
   ```

## Fix

- **Nothing running jobs:** start the worker, or wake the API with a request. The relay works
  through the backlog by itself.
- **A pass that fails each time:** the error in the logs says why, often a job that can't be
  queued. Fix it and deploy; the relay starts again from the oldest event waiting.
- **A transaction stuck for minutes:** `select pg_cancel_backend(<pid>);` cancels its query, and
  its pass rolls back without giving any number away. Only do this for one that is stuck.

## Afterwards

`ops:status` should say `Outbox: none.` within a minute. The jobs the relay queued then run in
each consumer's own queue. Any that fail for good show up under
[failed jobs](failed-jobs.md).
