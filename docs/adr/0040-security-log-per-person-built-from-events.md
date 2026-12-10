# 0040: A security log per person, built from events

- Status: accepted
- Issue: #57

## Context

Troupe lets someone's own Claude Code act for them through an agent token (§28), moves money only
once everyone approves (§52, §55), and changes who is in a project and what they may do (§16).
When something goes wrong, such as a leaked token or an approval someone doesn't remember giving,
the person needs to see what touched their account, and when. The activity feed (§20) shows what
happened in a project to everyone in it; tokens and payout accounts belong to no project, and the
feed is no list of one person's account.

## Decision

- **One log per person.** `security_events` holds, for one person, each event that concerns their
  account: an agent token made, first used or revoked; their payout account made or changed; a
  payout, a cost or a cancellation they approved; their role changed. Each entry keeps the event's
  id, who did it, through which channel, the project if there is one, and the event's details.
- **Built from events the features already record.** The `security-events` consumer reads them
  from the outbox (§10), and `securityEventOf` decides whose log each belongs in: the person a
  token or a payout account belongs to, whoever approved, the member whose role changed. Entries
  are keyed by the event's id, so a redelivered event adds nothing.
- **First use in the same unit.** A token's first use is an event of its own, recorded by the
  request that first authenticates with it, in one unit with a conditional update of the token's
  last use (`where last_used_at is null`): of two requests at once, exactly one records it.
- **The person's alone.** `GET /api/v1/me/security-events` lists their log, newest first. Agent
  tokens never reach `/api`, and no tool lists it, so no agent reads it.
- **Kept as long as the account.** The consumer of `user.deleted` deletes a person's entries
  (§13).

## Alternatives considered

- **Writing each entry in the service that acts.** Every money and membership service would carry
  the log's rules, and a new one could forget them. Each change already records its event in the
  same unit, with who did it and how (§10), so the log follows the events.
- **Reading the activity feed.** It is per project and shows to everyone in it, and tokens and
  payout accounts belong to no project.
- **Keeping entries after an account is deleted.** They are personal data with nobody left to
  read them; Troupe's own logs keep what an operator needs.

## Consequences

- An entry appears once the relay delivers its event, a moment after the action.
- A new kind of entry is a new type in `SECURITY_EVENT_TYPES`, which also sets the table's check
  (so it needs a migration), and its person in `securityEventOf`.
- Exporting one's data (#58) added `data_export.requested`, its own entry.
