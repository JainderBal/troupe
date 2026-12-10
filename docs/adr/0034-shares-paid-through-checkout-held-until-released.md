# 0034: Shares paid through Checkout, held until released

- Status: accepted
- Issue: #43

## Context

Once everyone approves a shared cost (ADR 0033), each member pays their share before whoever buys
it pays the vendor. It is the members' own money: backers' money never pays a cost (ADR 0032).
Troupe has to know who paid without ever seeing a card, can't trust a link back from Stripe, and
mustn't keep more than a share.

## Decision

- **Troupe asks, after the approval.** The unit that approves a cost enqueues a job that asks for
  a contribution of each share above zero, except the buyer's, who pays the vendor directly. An
  hourly sweep asks for any cost whose job never ran.
- **Stripe's Checkout, on Troupe's own account.** Each member pays on Stripe's page, in payment
  mode, with the share's ids in the metadata and the cost's transfer group on the payment. The
  money waits in Troupe's balance until the cost's rules release it to the buyer, or give it back
  (#44).
- **One Checkout at a time.** A pay link reuses the open Checkout while it has time left;
  otherwise it expires the one before and opens the next, numbered by an attempt counted under
  the share's lock, so two requests can't open two.
- **Only Stripe's webhook pays a share.** Troupe reads the Checkout afresh, then pays the share
  under the project's lock, so the last two payments fund the cost once.
- **A share is no income.** Its payment carries no project tag, so the ledger's income handlers
  and the reconciliation leave it alone; a job records it as the member's `cost_contribution` once
  Stripe settles the charge.
- **What a share didn't need goes back.** A second payment, or one after the share was no longer
  asked for, is refunded once, less Stripe's fee.
- **Reminders by the project's day.** An hourly sweep reminds each unpaid member once a day in the
  project's time zone, until the deadline.

## Alternatives considered

- **Destination charges to the buyer's payout account.** The money would leave before everyone
  paid, and a cancelled cost would need the buyer to pay it back.
- **A card saved and charged once everyone pays,** as pledges are (ADR 0030). Each member would
  save a card for every cost, and one declined charge would hold up the rest after the others
  were charged.
- **Trusting the return link.** Anyone can open `?paid=1`.
- **Shares recorded as income.** They would be split as the project's money at payout (#40),
  when they are each member's own.
- **One Checkout for the whole cost.** One member would front everyone's share.

## Consequences

- Troupe's Stripe balance holds members' money for costs until #44 releases or refunds it.
- The reconciliation compares income only. A share's payment is checked by its own jobs, and a
  dispute on one isn't recorded yet.
- Someone who pays a share twice gets the second payment back less Stripe's fee: Troupe never
  pays Stripe's fees.
- A Checkout opened just before the deadline can be paid for about half an hour after it, as
  Stripe keeps one open at least 30 minutes, and the payment counts.
