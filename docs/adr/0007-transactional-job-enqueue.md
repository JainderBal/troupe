# 0007: Enqueue jobs in the unit's transaction

- Status: accepted
- Issue: #9

## Context

Many changes cause work outside the database: an invitation sends an email, a sale starts split
transfers, an event schedules reminders. That work runs in jobs (ADR 0005). The job must exist
if and only if the change committed. A job enqueued before the commit can run for a change that
then rolls back; a job enqueued after the commit is lost if the process dies in between.

pg-boss keeps its own connection pool, so a plain `send` is a separate transaction. Drizzle runs
a transaction on a connection it does not expose.

## Decision

- `PostgresUnitOfWork` runs each unit on a connection it checks out itself: `begin isolation
level …`, the work, `commit`, and a Drizzle instance over that connection for `executor()`.
  Retries, nesting and AsyncLocalStorage work as before.
- `currentClient()` exposes the unit's connection. `PgBossJobQueue.enqueue` inside a unit passes
  it to pg-boss as the `db` option, so pg-boss inserts the job in the unit's transaction. Workers
  see it after the commit and never after a rollback.
- `UnitOfWork.afterCommit(callback)` runs code once the outermost unit commits, dropped on
  rollback and on retried attempts. The memory job queue uses it to add jobs enqueued in a unit.
- The unit listens for `error` on its checked-out connection, which the pool does not, and closes
  a connection that dropped or could not roll back instead of returning it to the pool.

## Alternatives considered

- **Enqueue after `run` returns.** Simple, but a crash between the commit and the enqueue loses
  the job, and every caller has to remember to do it.
- **Route every job through the outbox (ADR 0006).** The relay would enqueue jobs after commit
  without new machinery, but outbox events are for things users see, with audiences and stream
  numbers; jobs would wait for a relay pass and add rows nobody reads.
- **Reach into Drizzle's transaction for its connection.** It works, but depends on Drizzle
  internals (`tx.session.client`) that can change in any release, and Drizzle's own transaction
  returns a broken connection to the pool after a failed rollback.

## Consequences

- One Drizzle instance is built per unit (about 10 microseconds with today's schema).
- A keyed job enqueued in a unit waits for another open unit that enqueued the same key, like
  any insert into a unique column, and returns null once that unit commits.
