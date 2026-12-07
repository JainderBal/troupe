# 0014: Fractional ranks order the board, one write per move

- Status: accepted
- Issue: #19

## Context

The board (#19) shows each project's tasks in columns, and people reorder them all day by
dragging. The order must:

- survive many moves without drifting, and look the same to everyone;
- cost one write per move, since each write is a new version and an event;
- page through a column by a stable key;
- come out the same from the memory store and from Postgres.

Several members may move tasks in the same project at the same moment.

## Decision

- Each task has a rank: a base-36 fraction written without its "0." (`i` is 0.5), from the
  digits `0-9a-z` and never ending in `0`. Ranks compare byte by byte. Postgres stores them as
  `text collate "C"`, whatever the database's default collation, and a check refuses anything
  that is not a rank. Memory compares them with `<`.
- `rankBetween(before, after)` returns a rank strictly between two neighbours, either of which
  may be open. Between two ranks it takes their midpoint digit by digit, so there is always room.
  At an open end it steps one digit past the neighbour (`i` then `j` going down a column, `h`
  going up), so a column that grows at one end keeps its ranks short. Its result never ends in
  `0`, so there is always room below it too.
- A move names the task to go after in the target column (or none, for first). The service reads
  that task's rank and the next rank in the column, leaving out the task being moved, and writes
  one new rank for the moved task only.
- Every task change takes the project's row lock first, so ranks are computed one change at a
  time. Order is rank, then id, in case two columns' tasks ever share a rank.

## Alternatives considered

- **Integer positions.** Easy to read, but moving a task renumbers every task after it: many
  writes, many versions and events, and conflicts between people editing neighbouring tasks.
- **Floating-point positions.** One write per move, but repeated halving runs out of precision
  after about fifty moves into the same gap, and then needs renumbering anyway.
- **A linked list (previous and next ids).** Moves touch three rows, a page needs the whole list,
  and a broken link loses tasks from view.
- **Ranks with buckets and a rebalancing job.** Keeps ranks short forever, at the cost of a job
  and a moment where every rank changes. Not needed at a board's size.

## Consequences

- A move writes one row, emits one event and bumps one version.
- Ranks grow slowly where tasks pile up: a character every 35 or so tasks added at one end (a
  thousand tasks give 30 characters), and about a character every five moves into the same gap.
  If columns ever reach many thousands of tasks, a rebalancing step can be added without changing
  the API.
- Clients sort by rank as plain bytes, never by locale: the API documentation says so.
- All task changes in a project wait on one lock, which suits a team of a few creators.
