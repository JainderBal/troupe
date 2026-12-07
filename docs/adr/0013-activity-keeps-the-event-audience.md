# 0013: Activity entries keep their event's audience, checked when they are read

- Status: accepted
- Issue: #18

## Context

A project's activity feed shows what happened in it: proposals, invitations, members joining and
leaving, and later tasks, files and chat. Some of it is not for every member. Invitations are the
owners' business until one is accepted, a private lane is for its two creators, and a member who
leaves is told along with the members who stay. Every domain event already says who may see it
(its audience, §10), and the outbox keeps events for only 30 days.

The feed must show each person exactly what they may see, page through long histories quickly,
and survive the same event being delivered more than once.

## Decision

- The `activity` consumer adds one row per project event, with the event's id as its primary key
  and the event's audience copied into it: a kind (`members`, `owners`, `users`) and, for
  `users`, the ids named.
- Every read filters by audience in SQL, against the reader's role at the time of reading, as
  `canSee` decides. Paging happens after the filter, so a page is never short because of it.
- A redelivered event finds its row and adds nothing (`on conflict do nothing`), on top of the
  consumer's processed record, which is purged after 30 days.
- Events carry how they were made (`via`: `web`, `claude_code` or `system`), so the feed can say
  "via Claude Code" without looking anything up.

## Alternatives considered

- **Read the feed straight from the outbox.** No second copy, but events are purged after 30
  days, and the outbox is shaped for relaying, not for paging one project's history.
- **One row per reader (fan-out on write).** Reads become a plain index scan, but every event
  writes a row per member, and a member who joins later or becomes an owner would need rows
  backfilled. Checking the audience at read time gives a promoted member the owners' entries
  with no migration of rows.
- **Filter after loading a page.** Simpler SQL, but pages come back short or empty when most
  entries are hidden, and the cursor logic breaks.

## Consequences

- Who sees an entry follows the reader's role now: a new owner sees the earlier invitations.
  A `users` entry stays with the people it named, so someone who joins later never sees another
  pair's private lane.
- A consumer that adds feed entries for a new feature needs no change: its events' audiences
  already say who sees them.
- The memory store and Postgres must agree on the filter; the repository contract checks every
  audience against `canSee`.
