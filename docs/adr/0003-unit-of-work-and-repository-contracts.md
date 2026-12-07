# 0003: Unit of work and repository contract tests

- Status: accepted
- Issue: #5

## Context

Services make decisions that span several rows: accepting terms, splitting a sale, releasing a
shared cost. Those writes must commit together. Tests should run fast in memory, but the memory
version must not hide behaviour that only shows up in Postgres (rollback, locks, conflicts).

## Decision

- Services wrap work in `uow.run(async () => …)`. Repositories never take a transaction
  argument: the Postgres unit of work keeps the transaction in `AsyncLocalStorage`, and Postgres
  repositories query through `uow.executor()`. A nested `run` joins the outer unit.
- The default isolation is read committed. Decisions that read and then write a row lock it first
  with `getForUpdate`. Units that need more ask for serializable.
- The Postgres version retries the whole unit after a serialization failure (40001) or a
  deadlock (40P01). Therefore only database work runs inside a unit; external calls happen in jobs
  (through the outbox) or after the unit returns.
- The memory version runs units one at a time on a `MemoryStore` and restores a snapshot when
  the work throws. Running one unit at a time makes it serializable by construction.
- Every repository has one contract suite. It runs against the memory version in the normal test
  run and against the Postgres version (Testcontainers, a database cloned from a migrated
  template per test file) in `test:pg` and in CI.

## Consequences

- Service code is the same for both versions and needs no transaction plumbing.
- Units must be re-runnable. Code review checks that no external call sits inside `uow.run`.
- Nested units have no savepoints: an inner failure that the outer work catches does not undo
  the inner writes on its own.
- The memory version cannot show lock contention, so concurrency behaviour (retries, deadlocks)
  is tested against Postgres only.
