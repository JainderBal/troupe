# 0037: Sales only once done, through Troupe's own prices

- Status: accepted
- Issue: #38
- Amended by: [0044](0044-selling-any-time-the-page-is-open-refunded-on-cancel.md), which puts
  offers on sale any time the page is open, holds the terms while they are, and refunds a
  cancelled project's sales (#144)

## Context

Once a project is done, its team sells what it made: a course, a preset pack, a zine, tickets.
Buyers come through each member's own posts and DMs, so the link that brought them should be
credited, as backers' are (§42, §49). The money must land in Troupe's Stripe account, tagged so
the ledger records it under a source of the terms (§47) and the next payout splits it (§55).
Troupe never sees a card. Nobody approves a sale, so nothing about it may depend on anyone acting
later, and a buyer must never pay a price other than the one the page showed.

## Decision

- **On sale only in a done project.** Owners write drafts any time, but an offer goes on sale
  only once the project is done. A done project is never cancelled (ADR 0032) and its terms no
  longer change, so the offer's source and currency hold for good, and no sale is ever owed back
  because its project was cancelled. What isn't finished yet is backed (ADR 0030), not sold.
- **Under a source of the terms paid through Troupe.** Going on sale takes the source the offer
  names, or the agreement's only one paid through Troupe, and the agreement's currency, fixed the
  first time. Its source changes only off sale.
- **Troupe's own product and prices in Stripe.** Each offer has one product, under an id Troupe
  chooses (`troupe_offer_{offerId}`), so making it again finds it. Each amount it ever charges is
  its own price, keyed by offer, currency and amount: prices never change in Stripe, so a new
  price is a new one. A job makes them after the offer goes on sale or changes, and keeps them
  only while the offer is still at the version they were made for.
- **Checkout from the page, anyone with the link.** The page's link opens Stripe's Checkout in
  payment mode for the offer's current price, with no customer: Stripe asks for the email. A buyer
  who comes before the job has the product and price made at once. The payment carries Troupe's
  tag, the offer as its origin and the ref code when it is a member's, so the ledger records it
  from the payment like any income.

## Alternatives considered

- **Selling while the project is active.** A cancelled project would owe its buyers refunds, and
  the terms could change the source or currency under an offer on sale; every sale would need a
  lock on the terms, as a live campaign holds them (§49).
- **A payment link per member.** One link per member and offer, kept in step with each price
  change, and none of the page's own checks.
- **Price data on each Checkout.** No product to find the offer by in Stripe's Dashboard and
  reports, and nothing that stays the same across Checkouts.
- **Stripe's own idempotency for the product.** A key remembers the parameters it was first sent
  with, so a renamed offer would be refused; Troupe's own id finds the product whatever it is
  called by then.
- **Recording the sale from `checkout.session.completed`.** The ledger already records every
  income from its payment, by the tag it carries (§47); a second path would only race it.

## Consequences

- A team has to list a source paid through Troupe before the project is done: terms don't change
  once it is.
- Stripe forgets idempotency keys after a day, so a price changed back after that makes another
  price for the same amount. Checkouts still sell what the offer charges.
- A Checkout opened just before an offer is archived still takes its payment within the hour it
  stays open, and that sale counts like any other.
