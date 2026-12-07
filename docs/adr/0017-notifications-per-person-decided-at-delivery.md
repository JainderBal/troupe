# 0017: Notifications are kept per person, and who is told is decided at delivery

- Status: accepted
- Issue: #25

## Context

Notifications tell one person that something needs them: an invitation, a mention, a task or a
checklist item, terms waiting for their answer, a suggestion waiting for an owner. Each has its
own read state, and may also send an email, which cannot be taken back. Some go to people outside
the project's feed: an invitee is not a member yet.

Domain events are recorded in the unit that makes the change, and the consumer runs a moment
later, after the relay (§10). In between, the change can be overtaken: the invitation revoked,
the proposal superseded, the member gone.

## Decision

- **One row per person told** (fan-out on write), holding its read state. Unread counts and the
  inbox are index scans on the person's own rows.
- **Who is told is decided when the consumer runs**, from the project as it is then: members
  still in it, an invitation still waiting, a proposal still open and who has accepted it. The
  event's actor is always left out, their own Claude Code included.
- **A row keeps ids, not words**: what the app links to, the actor and `via`. Names and titles
  are read when listed. A mention keeps none of the message, in the app or by email.
- **Once per person and event**: on top of the consumer's processed record, a unique
  `(user_id, event_id)` index, and inserts that do nothing on conflict. A person who has the
  notification already gets no second email.
- **Preferences per type and channel**, on until turned off. A type without a row reads as on,
  so a new type needs no backfill.
- **An invitee with an account hears through notifications**, so their email preference applies
  to invitations too. Only an invitation to an address nobody has claimed is emailed directly, as
  its link carries the token.

## Alternatives considered

- **Read notifications from the activity feed**, filtered by audience as ADR 0013 does. No second
  copy, but no read state per person, and a mention or an invitation is about one person, often
  someone the feed does not show it to.
- **Decide who is told when the event is recorded**, naming them in its payload. The event would
  be complete on its own, but it would tell people about an invitation revoked or a proposal
  superseded a moment later, and someone who left before the relay ran.
- **Copy the message into the notification and the email.** More useful at a glance, but the
  words would outlive editing and deleting, and leave Troupe in inboxes nobody controls.

## Consequences

- A new type is a case in `noticeOf`, a rule for its recipients, an email template and a
  migration of the type check.
- A notification stays as it is when what it is about changes; the app shows the thing as it is
  now.
- Being told depends on the moment of delivery: a member who leaves a second after a mention
  misses it, which is what leaving means.
- Someone who leaves a project loses what it told them; a deleted account or project takes its
  notifications with it.
