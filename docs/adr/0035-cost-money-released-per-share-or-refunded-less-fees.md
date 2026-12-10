# 0035: Cost money released per share, or refunded less fees

- Status: accepted
- Issue: #44

## Context

Members' shares of a cost wait in Troupe's Stripe balance once paid (ADR 0034). Once everyone
has paid, the buyer needs the money to pay the vendor; if the cost ends first, members need it
back. Approvals are by hand only, and no person or Claude Code may move money: the cost's rules
have to. Troupe never pays Stripe's fees, and must never send money it doesn't hold, or send it
twice.

## Decision

- **Released by a job, once everyone paid.** Funding a cost enqueues its release. The job commits
  the release under the project's and the cost's locks first, so a cancellation racing it either
  wins or finds the cost released, then makes the transfers outside the unit.
- **One transfer per share, from its own charge.** Each share's transfer is what Stripe holds of
  that payment, its amount less Stripe's fee, with the payment's charge as `source_transaction`,
  so Stripe never sends money it hasn't settled. A share's id is in the transfer's idempotency
  key and metadata, and the cost's transfer group is listed first, since Stripe forgets keys after
  a day.
- **Held for a buyer who can't be paid.** Until the buyer's payout account can receive money, the
  money stays held, and the buyer hears once. An account becoming enabled starts the release; a
  week after funding, or by the deadline if later, the cost is cancelled and refunded instead.
- **Refunds less Stripe's fee.** A cost that ends before its release gives each member back what
  they paid less the fee Stripe kept, by a job per share whose key names the amount. A disputed
  payment is left to the bank.
- **The deadline is a rule.** An hourly sweep cancels costs past their deadline before everyone
  paid, restarts releases and refunds that gave up, at most once an hour each, and tells everyone
  once when a receipt is two weeks overdue. It never calls Stripe itself.
- **A receipt from the buyer, by hand.** Only the buyer completes a released cost, with what they
  spent and the receipt's file unless the cost needs none.
- **Every change in the cost's history,** by a person or a rule, in the unit that makes it.

## Alternatives considered

- **One transfer for the whole cost.** It would need Troupe's available balance to cover money
  still pending, and a failure couldn't be pinned to a share.
- **Releasing only after a receipt.** The buyer needs the money to pay the vendor first.
- **Refunding in full, fee included.** Troupe would pay Stripe's fee on every cancelled cost.
- **Holding until the buyer sets up payouts, however long.** Members' money could be stuck
  indefinitely.
- **A person or Claude Code releasing or refunding by hand.** Approvals are by hand, but money
  moves only by the rules everyone approved.

## Consequences

- The buyer receives the total less Stripe's fees; a team that wants the buyer whole approves a
  total that includes them.
- Once released, a cost can't be cancelled. If the buyer's account stops receiving money after
  the release, its transfers fail and are tried again every hour until it can: nothing is
  refunded.
- A share whose payment was disputed before its transfer counts as released with no transfer,
  and one disputed before its refund counts as refunded with nothing sent: the bank decides.
- A refund that an earlier try already made is recorded without its id.
- Members aren't notified of their refund; the activity feed shows it.
- Transfers are in the currency Stripe settled each payment in, which can differ from the cost's.
