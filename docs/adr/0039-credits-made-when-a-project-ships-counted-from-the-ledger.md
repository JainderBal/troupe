# 0039: Credits made when a project ships, counted from the ledger

- Status: accepted
- Issue: #101

## Context

When a project ships, everyone who made it should be able to show it on their profile: the
project, the role they had, when it came out, and what their link brought. Projects change after
the fact only in small ways (a done project is read-only, §19), but people do: they leave, delete
their accounts, and open roles are renamed or removed before the end. Money keeps arriving after
the release, and v1 is private: nothing about a person is listed for anyone who can't see their
profile (#89).

## Decision

- **Made in the completing unit.** Completing a project credits, under its row lock, every owner
  and member still in it, and everyone who left after one of their parts was approved. Someone
  still joining, someone who left with nothing approved, and a deleted account get none. A unique
  row per person and project makes each credit once.
- **What shipped, kept.** A credit keeps the project's title, the role's title and the release day
  as they were when the project was done: the open role a member was picked for, or `Organizer`
  for an owner and `Member` for anyone else; the release date the terms agreed, or the day it was
  completed in the project's time zone.
- **Counts read from the ledger.** A credit keeps its member's ref code, and the backers and
  buyers it shows are counted from the ledger each time it is read, as the money page counts each
  member's. A credit never shows money.
- **Where the profile goes.** Credits are listed to whoever may see the profile, latest release
  first; a member hides one, by hand, and then only they see it, in their own list.
- **Deleted with the account.** The `user.deleted` consumer deletes a person's credits, as with
  their other personal data.

## Alternatives considered

- **Making credits from the `project.completed` event.** For a moment a done project would have no
  credits, and someone could leave or delete their account in between. The completing unit already
  holds the project's lock and sees its members as they were when it ended.
- **Working credits out from memberships when read.** A credit would change when someone renamed a
  role afterwards, and would vanish with a membership's end; it is a record of what shipped.
- **Storing the counts on the credit.** They would go stale with every later sale, and the ledger
  already holds them, by ref code.
- **Showing what each member earned.** Pay is between the team; a profile shows what was made and
  who it reached, never money.
- **Owners granting credits by hand.** Nothing would stop a credit for someone who did nothing.
  Approved parts are the record of who did the work; a leaver's credit needs one.

## Consequences

- A role renamed or removed after the release doesn't change a credit, and neither does anything
  about the project, which is read-only once done.
- Someone who left before any part of theirs was approved gets no credit, even if they helped in
  ways Troupe didn't record.
- A refund or a dispute doesn't take a backer or buyer away, as on the money page, and every
  currency counts.
- Reading a page of credits costs one more query, on an index of income by project and ref code.
