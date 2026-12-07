# 0006: Number outbox events at relay time

- Status: accepted
- Issue: #8

## Context

Domain events go through a transactional outbox: a service inserts them in the same transaction
as its change, and a relay passes committed ones to consumers. Readers of a stream (a project's
events, a user's events) need numbers they can resume from, for example a realtime client that
reconnects with the last number it saw. That only works if the numbers are gap-free and no event
ever appears below a number a reader has already seen.

Insert order does not give that. A unit can insert an event, run for a while, and commit after
a unit that inserted later. A reader that saw the later event's number would never see the
earlier one. Postgres sequences also leave gaps when transactions roll back.

## Decision

- Events get an insert-ordered `position` (a bigserial), used only to order pending events.
- The relay numbers events. Each pass takes a transaction-level advisory lock, reads the
  committed events that have no numbers in position order, and gives each one the next number of
  each of its streams from a counter row, all in one transaction.
- Numbers therefore follow commits. An event that commits after a pass read the outbox gets a
  number in a later pass. Events that depend on each other are numbered in the order they
  happened, since the later one was inserted after the earlier one committed. Events from
  concurrent units get some fixed order.
- The relay enqueues consumer jobs and then marks events relayed. Events numbered by a pass that
  died before marking are found again, keep their numbers, and are enqueued again under the same
  job key.

## Alternatives considered

- **Number at insert time with a lock per stream.** It is gap-free, but every write to a project
  would queue behind every other write to it, for the whole transaction.
- **Use the commit timestamp or transaction ids.** `track_commit_timestamp` is a server setting
  that managed hosts may not allow, and timestamps can tie. Ordering by transaction id with
  snapshot `xmin` checks orders by when transactions started, not when they committed.
- **Let consumers order events themselves.** That pushes the hard part into every consumer, and
  the realtime client would still have no number to resume from.

## Consequences

- One relay pass at a time across all workers. The passes are short (a batch of 100 events,
  a few statements each), far within what the product needs. Streams could be sharded by lock key
  if that ever changed.
- An event becomes visible to readers of its stream only after a pass, normally within
  milliseconds of its commit (the NOTIFY wakes the relay) and at most 5 seconds (the polling
  interval).
