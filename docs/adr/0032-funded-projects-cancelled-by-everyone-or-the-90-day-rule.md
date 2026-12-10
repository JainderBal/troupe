# 0032: Funded projects cancelled by everyone, or by the 90-day rule

- Status: accepted
- Issue: #99

## Context

Once a campaign collects, what backers paid waits with Troupe until the project ships (#40). A
team can still fail to make what it promised: its lead leaves, a location falls through. Backers
who paid for something that will never come should get their money back, and a team that went
quiet shouldn't hold it forever. Cancelling moves money, so the whole team has to agree to it by
hand, and every backer has to be refunded once, whatever fails along the way. Troupe never pays
Stripe's fees, and costs a member covered (#43) are never paid back from backers' money.

## Decision

- **Everyone who works in it agrees.** An owner asks, with a reason. The project is cancelled only
  once every owner and member has approved, and one decline ends the request. Those still joining
  don't decide, and a request lapses when someone joins or leaves the work, so it always asks the
  team as it is.
- **By hand only.** No Claude Code reads or decides on a request: no MCP tool offers it, REST
  refuses agent tokens, and the service refuses agents.
- **One unit cancels.** The last approval cancels the project, its campaign and its open terms in
  a unit that locks the project, so two last approvals at once cancel it once. Nothing in that
  unit calls Stripe.
- **The sweep refunds.** The cancelled campaign is unsettled again, and the campaign sweep settles
  it as it settles a failed one: payments not yet confirmed are cancelled in Stripe, cards are let
  go, and every paid pledge is refunded by its own job, less Stripe's fee on it.
- **The 90-day rule.** Troupe cancels a funded project that hasn't shipped 90 days after its
  agreed release date, after warnings 30 and 7 days before, and never sooner than a week after the
  last one. Agreeing a later release date moves the date.
- **Nothing once anyone was paid.** A project that paid anyone from backers' money (#40) can't be
  cancelled this way.

## Alternatives considered

- **An owner cancels alone.** Members who did their part would lose what the terms owe them
  without a say, which the unanimous agreements (#17) exist to prevent.
- **A majority decides.** Everyone agreed the split; undoing the project that pays it takes
  everyone too.
- **Refunding in the unit that cancels.** Stripe would be called inside a database transaction,
  and a refund that failed would roll the cancelling back or leave it half done. The sweep and its
  jobs already refund a failed campaign's backers once (ADR 0031).
- **Refunding in full.** Troupe would pay Stripe's fee on every payment, from money it doesn't
  have (ADR 0031).
- **No deadline.** A team that went quiet would hold backers' money for good.

## Consequences

- Refunds start within five minutes of cancelling, not at once; the ledger shows what is still
  owed meanwhile.
- One member can keep a failing project going by declining, until the 90-day rule cancels it.
- A payment that confirms in the moment between cancelling and the sweep is charged, then refunded
  less Stripe's fee.
- Costs members paid (#43) are theirs to settle; backers' money never repays them.
- A project that paid anyone out can't be cancelled and refunded: by then the money is spent.
