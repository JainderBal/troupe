# 0012: Agreements are frozen copies, made in the unit that accepts the terms

- Status: accepted
- Issue: #17

## Context

Work and money depend on what the members agreed: revenue (#39) splits every sale by the
agreement in force when it happened, and deliverables are checked against it (#33–#35). Terms are
negotiated as proposals (#16). When the last member accepts one, something has to say "this is
now the agreement", and that record must never change afterwards, even when the terms are amended
later.

The outbox (ADR 0006) lets other parts of the system react to `terms.accepted` after the fact.
Reacting that way would leave a window, until the relay runs, where the terms are accepted but
there is no agreement: an owner could fail to activate the project, or a sale could find nothing
in force.

## Decision

- The unit of work that records the last acceptance also creates the agreement. It already holds
  the project's row lock, so agreement versions are numbered one at a time.
- An agreement copies the accepted terms (dates, notes, deliverables, split, who accepted and
  when) instead of pointing at the proposal. It has a version (1, then one more per accepted
  amendment) and takes effect when its last member accepted, never before the previous version.
- Nothing changes an agreement. The repository has no update. In Postgres, a trigger refuses
  every `UPDATE` on the agreement tables (`restrict_violation`). Rows go only when their project is
  deleted, which is allowed only while the project is forming.
- "In force at time T" is the latest version that had taken effect by T. A version that took
  effect at the same moment as an earlier one wins from then on.

## Alternatives considered

- **An outbox consumer of `terms.accepted`.** It decouples the two features, but leaves the
  window above and needs its own idempotency for redelivered events.
- **The agreement as a pointer to the accepted proposal.** Less duplication, but the agreement
  would then be only as immutable as the proposal tables, which are written for a negotiation and
  do change while a proposal is open.
- **A single JSON document per version.** Simple to freeze, but it loses the foreign keys and
  checks the part tables have (every share is between 0 and 10,000 bps; every person is a user).

## Consequences

- The terms service depends on an `AgreementRecorder`, as memberships depend on the proposal
  canceller (#16).
- Correcting an agreement means amending it: the members agree on a new version.
- A later revenue feature reads `agreements/at`, whose answer for a past time never changes.
