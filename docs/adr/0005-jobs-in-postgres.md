# 0005: Background jobs in Postgres with pg-boss

- Status: accepted
- Issue: #7

## Context

Troupe needs background work from the first features on: emails (#9), the outbox relay (#8),
webhook follow-ups, daily briefs, event reminders and clean-up. Jobs must survive restarts and
deploys, run once per key even when enqueued twice, retry with backoff, and stop cleanly when the
platform sends SIGTERM. The product runs on one Postgres database and a small team: every extra
service is something to host, secure, back up and pay for.

## Decision

- Jobs live in Postgres, in pg-boss's own `pgboss` schema. pg-boss claims jobs with
  `SELECT … FOR UPDATE SKIP LOCKED`, so several workers can run side by side.
- A separate worker process runs jobs and fires cron schedules. The API process only enqueues.
  With memory data (development without a database) the API runs jobs itself.
- Job handlers sit behind a `JobQueue` port with a memory version, so services and jobs are
  tested without a database; the pg-boss adapter has its own Postgres tests.
- Delivery is at least once: handlers must be safe to run twice. Dedupe keys become job ids, so
  Postgres's primary key refuses duplicates.

## Alternatives considered

- **Redis with BullMQ.** Mature and fast, but a second datastore to run and keep consistent with
  Postgres. A job could not be enqueued in the same transaction as the row that caused it, which
  the outbox (#8) relies on.
- **A hand-written jobs table.** Small at first, but retries, expiry, cron, retention and
  graceful shutdown are exactly the parts that are easy to get subtly wrong.
- **The hosting platform's cron and queue products.** They tie the code to one provider, and
  local development would need emulators.

## Consequences

- Job throughput is bounded by Postgres, far above what a creator workspace needs. pg-boss can
  partition a queue into its own table if one grows large.
- pg-boss installs and migrates its own schema on start, so the database user needs `CREATE` on
  the database (as it does for our migrations).
- A job's key is remembered only while pg-boss keeps the job (7 days after it finishes). Work
  that must never repeat records its own fact in the database (for example a "sent" row).
