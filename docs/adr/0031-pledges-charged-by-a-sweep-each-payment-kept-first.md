# 0031: Pledges charged by a sweep, each payment kept first

- Status: accepted
- Issue: #98

## Context

At its deadline, up to 60 days after launch, a campaign whose active pledges reach its goal
charges each backer's saved card without the backer there, and one that doesn't lets every card
go (ADR 0030). Charging moves money: a pledge charged twice is a backer charged twice, and Troupe,
the worker or Stripe can fail between any two steps. Some charges fail, when a card was declined
or its bank wants the backer there. And a campaign can still fail after charging, when too many
charges failed, so the backers who paid are refunded, while Stripe keeps its fee on a refund.

## Decision

- **A sweep finds the deadlines.** Every five minutes, `campaign.sweep` closes the live campaigns
  whose deadline has come and settles those whose week to pay is over. Each step is safe to run
  twice, and the sweep restarts, at most once an hour, any pledge's job that gave up.
- **Each payment is kept before it is confirmed.** A pledge's payment is made unconfirmed, with a
  key per pledge, and kept on the pledge in a unit that locks it. Only then is it confirmed, with
  a key per pledge. Every run confirms the payment the pledge kept, so a backer is charged at most
  once.
- **A week to pay.** A failed charge emails the backer a new link to pay through Checkout within
  7 days. The campaign is funded as soon as what it collected reaches its goal; when the week is
  over, unpaid pledges are dropped, and a campaign still short of its goal fails after all.
- **Refunds keep Stripe's fee.** A backer of a campaign that fails after collecting gets back what
  they paid, less Stripe's fee on it, read from the ledger (ADR 0028). Troupe never pays Stripe's
  fees.

## Alternatives considered

- **A job scheduled at launch, for the deadline.** The deadline would live in two places, a lost
  job would leave a campaign live for good, and a cancelled campaign would have to find and cancel
  its job. The sweep reads the deadline from the campaign, for a query every five minutes.
- **Making and confirming the payment in one call.** If Troupe stopped after Stripe charged but
  before the payment was written down, only the idempotency key would stop a retry from charging
  again, and Stripe keeps keys for a day. A payment kept first is confirmed again, which only
  reads how it stands.
- **Funding only when the week ends.** A campaign that collected everything at its deadline would
  wait a week to be funded.
- **Dropping a failed charge at once.** A backer whose card expired since they pledged would be
  lost, though they still want to pay.
- **Refunding in full.** Troupe would pay Stripe's fee on every payment of a failed campaign, from
  money it doesn't have.

## Consequences

- A campaign closes up to five minutes after its deadline.
- A campaign can be funded though some backers never paid.
- A backer of a campaign that fails after collecting gets back a little less than they paid, and
  the email says how much Stripe kept.
- A disputed payment isn't refunded: the backer's bank settles it, and the sweep warns of it each
  hour while the pledge stays paid.
