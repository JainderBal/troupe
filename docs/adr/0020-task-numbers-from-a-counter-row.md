# 0020: Task numbers per project, from a counter row

- Status: accepted
- Issue: #28

## Context

A creator starts work by typing `claude "Work on Troupe task T-12"`. People say "T-12" in chat
and on calls too, so a task needs a short name that people can type and read aloud. Ids are
UUIDs, which nobody types.

The name has to hold up:

- **Unique in its project**, even when two people make tasks at the same moment.
- **Never given twice.** A deleted task's number must not come back on a new task: an old
  message or note saying "T-12 is done" would then point at the wrong work.
- **Short.** It counts from 1 in each project, not across Troupe.

## Decision

- **`tasks.number`**, an integer from 1, unique per project (`tasks_number_idx`), shown as
  `T-<number>` (`taskRef`). References are read leniently: `T-12`, `t-12` and `T12` all work.
- **A counter row per project**, `task_counters (project_id, last_number)`. Making a task takes
  the next number with one upsert in the unit that inserts the task: insert the row with 1, or
  add one to it, and return the number. The upsert locks the row until the unit ends, so tasks
  made at once queue for their numbers and get one each. The counter only grows: a deleted
  task's number is gone for good. It goes with its project.
- **Tasks made before #28** were numbered by the migration in each project, in the order they
  were made (by time, then id), and each project's counter starts at its last number.
- **A reference names one task in one project.** Without a project, an agent's reference is
  looked for in every project its person is in; a number in more than one is refused as
  ambiguous, listing them, rather than guessed.

## Alternatives considered

- **`max(number) + 1` when inserting.** Needs a lock on the project to be safe, and gives a
  deleted last task's number to the next task.
- **A Postgres sequence per project.** One database object per project, made and dropped with
  projects, outside Drizzle's schema; sequences also skip numbers on rollback, which is harmless
  but surprising.
- **One sequence for all of Troupe.** Simple, but numbers grow large quickly and say nothing
  about the project: a new project's first task would be T-48213.
- **A short hash of the id.** Unique enough, but not something people say or remember, and not
  in order.

## Consequences

- Making a task in a project waits briefly for any other task being made there, which is the
  project's row lock's job already: tasks are made under it.
- The memory repository keeps the same counters, so the contract suite checks numbering on both.
- Numbers may have gaps where tasks were deleted; people are used to that from issue trackers.
- An agent asked about a number in several of its person's projects gets an error it can act on
  (name the project), never a guess.
