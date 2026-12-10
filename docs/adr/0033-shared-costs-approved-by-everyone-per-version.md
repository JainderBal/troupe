# 0033: Shared costs approved by everyone, one version at a time

- Status: accepted
- Issue: #42

## Context

Some of a project's work costs money: a studio, gear, travel. Members pay for it themselves (#43),
since backers' money never pays a cost (ADR 0032), so nobody should pay toward something they
didn't agree to, at a price they didn't agree to. Teams negotiate: the price changes, and someone
offers to cover more. And the team can change while a cost is still open: someone joins, someone
leaves.

## Decision

- **The task's creator proposes.** A cost is for a task, proposed by whoever created it, owner or
  member, so the person who owns the work owns what it costs.
- **Everyone approves the same version.** Every owner and member has a share, zero included, and
  the cost is approved only once all of them have approved one version. Proposing approves it.
- **Counter-offers start over.** Anyone with a share can change the terms. That makes the next
  version, and the approvals of the one before no longer count. Answering a replaced version is a
  conflict, so nobody approves terms they didn't see.
- **One unit decides, under the project's lock.** Approving locks the project, then the cost, so
  two last approvals at once approve it once.
- **The team as it is.** Someone joining the work or leaving it, or the project being cancelled,
  cancels every cost not yet released; completing the project cancels only the open ones. Troupe
  cancels them in the unit that makes the change, by nobody, saying why.
- **By hand only.** No Claude Code proposes, reads or decides on a cost: REST refuses agent tokens
  and the service refuses agents. Members' Claude Code may draft costs later (#45); approving
  stays with people.
- **Shares belong to people.** Shares and approvals name the person, as terms and agreements do,
  not their membership.

## Alternatives considered

- **An owner approves costs alone.** Members pay their shares themselves, and one person can't
  commit someone else's money.
- **A majority decides.** The rest would still pay shares they refused.
- **Approvals kept across counter-offers.** An approval of $300 would count toward $600.
- **Costs kept when the team changes.** A newcomer would owe a share they never saw, and someone
  who left would still owe one, so the shares would no longer match the team.
- **Shares by membership.** A membership ends when someone leaves, and a new one starts if they
  come back, while terms and agreements name people. Costs lapse whenever anyone joins
  or leaves anyway, so a cost never outlives the memberships it would name.

## Consequences

- A cost changes until everyone agrees, and anyone with a share can hold it up by not approving,
  or end it by declining.
- Every change to the team starts the open and approved costs over: their proposers propose them
  again, for the team as it is.
- Completing a project keeps its approved costs, which still get paid and released (#43, #44).
- A task can be deleted; its costs stay, without it.
