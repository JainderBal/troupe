# 0038: Settle-ups declared monthly, paid in through Checkout

- Status: accepted
- Issue: #100

## Context

Some of what a project earns lands with one member, and Troupe can't see it: AdSense on one shared
upload (YouTube pays only its uploader), a brand deal for the project, any other income outside
Troupe. The terms name each such `settled_up` source's receiver (§40). That money has to reach
the ledger (§47) like any other income, so the next payout splits it (§55), and everyone in the
project has to be able to see what was declared and what was paid. Troupe never touches a card,
never pays Stripe's fees, and no agent moves money.

## Decision

- **One declaration per source and month.** The receiver declares what came in for a month, in
  the terms' currency, with links and the project's files that show it. Reminders ask for a month
  and the money page shows months, so a month is the unit rather than any period. Nothing at all
  is declared as 0 and is paid at once, which stops the reminders.
- **Only the receiver, only by hand.** Only the member the terms in force name declares, pays in
  or cancels, in the web app. Everyone who works in the project reads every declaration, their
  Claude Code too, read only.
- **Paid in through Checkout, recorded by the ledger.** Paying in opens Stripe's Checkout for what
  was declared, cards only, carrying Troupe's tag with the settle-up as its origin. The ledger
  records the income from the payment, like every income, and Stripe's webhook marks the
  declaration paid, once, under its row lock.
- **Corrections are new declarations.** One declaration of a month waits to be paid in at a
  time; a paid one never changes, and at most 20 declarations a month keep a source's record
  readable.
- **Reminded hourly, once a month.** A job reminds each receiver of last month from 9:00 on the
  first in the project's time zone, while nothing for it is declared, from the release month
  through the end date's, or for a year without one. A row per source and month makes it once.

## Alternatives considered

- **A free period per declaration.** Overlapping periods would make "what was declared for March"
  ambiguous, and reminders and the money page would have to cut periods into months anyway.
- **Paying in by transfer or invoice.** Troupe would have to match bank transfers by hand; a
  Checkout tagged like every other payment lands in the ledger without anyone matching anything.
- **Recording the income from `checkout.session.completed`.** The ledger already records every
  payment by its tag (§47); the webhook only marks the declaration paid, so the two never race
  for the money.
- **Editing a paid declaration.** Everyone splits what was paid; changing it afterwards would
  rewrite what a payout already counted. A correction is another declaration.

## Consequences

- Settled-up money is only as complete as what receivers declare: Troupe can't see their AdSense.
  The record, the reminders and everyone's view of it are what keep it honest.
- A payment Stripe takes for a declaration cancelled at the same moment is still income in the
  ledger, split like any other; the declaration stays cancelled and the log says so.
- Stripe's fee comes out of what is paid in, as from every income, so receivers pay in what they
  declared and the team splits it net of the fee.
