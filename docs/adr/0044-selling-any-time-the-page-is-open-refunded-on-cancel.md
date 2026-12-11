# 0044: Selling any time the page is open, refunded on cancel

- Status: accepted
- Issue: #144
- Amends: [0037](0037-sales-only-once-done-through-troupes-own-prices.md)

## Context

[ADR 0037](0037-sales-only-once-done-through-troupes-own-prices.md) put offers on sale only once
their project was done. Teams sell well before then: seats at the dinner the project puts on,
tickets to a screening, pre-orders, merch. A supper club sells its seats before the night, not
after it.

Two things kept sales to done projects:

- a cancelled project would owe its buyers their money;
- new terms could change an offer's currency or source while it was on sale.

Troupe already answers both for backing. A funded project that is cancelled refunds every pledge,
less the fee Stripe kept ([ADR 0032](0032-funded-projects-cancelled-by-everyone-or-the-90-day-rule.md)),
and a live campaign holds the terms to its currency and source (§49).

## Decision

- **On sale any time the page is open.** An offer goes on sale before the project is done or
  after, but never once it is cancelled. Buying still needs the page open (§37).
- **What is on sale holds the terms.** While an offer is on sale, new terms keep its currency and
  its source, still paid through Troupe (422 `currency_locked`, `source_locked`), as a live
  campaign's do.
  - A terms proposal still open that would break that keeps the offer off sale (409
    `open_terms_conflict`).
  - So does a currency the terms have since left, for an offer that sold in it (409
    `currency_changed`): a new offer sells in the new one.
- **A cancelled project gives every sale back, less Stripe's fee.** Cancelling queues one job for
  the project, `sales.refund`, in the same unit.
  - It refunds each sale what its buyer paid, less the share of it Stripe kept as its fee, as a
    pledge's refund does. Troupe never pays Stripe's fees.
  - It waits for the ledger to record a fee, and leaves a disputed payment to the bank.
  - Each refund's key names the sale and its amount, so the job runs again safely.
  - A sale paid after the project was cancelled, through a Checkout opened before, is refunded
    when the ledger records it.

## Alternatives considered

- **Keeping sales for done projects.** Tickets and pre-orders, most of what a team sells before
  release, would go through another tool, and their money would miss the split.
- **Refunding in the campaign sweep, with the pledges.** That sweep settles a campaign, and a
  project's sales don't belong to its campaign. A job of their own pages through the ledger outside
  any unit, and retries on its own while fees are recorded.
- **One job per sale, queued when the project is cancelled.** The cancelling unit would read
  every sale, and a project with many would hold its locks for as long.
- **Refunding what the buyer paid in full.** Someone would pay Stripe's fee for them: Troupe, or
  the team out of what it never made. Pledges set the rule already.
- **An event per sale given back.** The ledger records each refund from Stripe's webhook and tells
  members with `income.updated` (§47).

## Consequences

- Owners can sell before release. While anything is on sale, changing the currency or the source
  it sells under means taking the offers off the page first.
- A buyer of a project that is cancelled gets back what they paid less Stripe's fee. The page
  should say so before they pay.
- A project is only cancelled once its campaign collected (ADR 0032), so the sales of a project
  without a campaign stand. Refunding one buyer outside a cancellation isn't something Troupe does
  yet.
