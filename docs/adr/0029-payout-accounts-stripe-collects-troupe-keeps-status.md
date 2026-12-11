# 0029: Payout accounts: Stripe collects the details, Troupe keeps the status

- Status: accepted
- Issue: #37
- Amended by: [0043](0043-payout-accounts-made-with-accounts-v2-read-through-v1.md), which makes
  the accounts with Stripe's Accounts v2

## Context

A payout (#40) sends each member their cut with a Stripe transfer, which needs a connected account
of theirs that can receive transfers. Members are creators and the people they team up with,
wherever Troupe's Stripe account can pay. Opening such an account means proving who you are and
giving a bank account, which Troupe must never see or keep. An account's country can't change,
and what Stripe needs from an account changes over time: it can ask for more, stop transfers to
it, or reject it.

Stripe now configures connected accounts by `controller` properties instead of a type (Standard,
Express or Custom). A member in another country than Troupe's account can be paid only under
Stripe's recipient service agreement, and only in the countries Stripe supports for Troupe's.

## Decision

- **One account per person.** Troupe makes it in the country the member says they live in, with
  an idempotency key per person, and keeps one row per person: every project pays them through
  it. Asked again, Troupe gives back the account they have.
- **Stripe collects everything.** The account is made with Stripe collecting the requirements on
  its own pages, the Express dashboard for the member, and Troupe paying Stripe's fees and bearing
  losses, as that dashboard needs. It asks for the `transfers` capability only, and, for a member
  abroad, the recipient service agreement. The member reaches Stripe's pages through links Troupe
  makes on demand.
- **Troupe keeps the status, never the details.** A row holds Stripe's account id, the country, a
  status read from the `transfers` capability, the disabled reason and whether onboarding is done,
  and the names of what Stripe still needs. Never their values, and never a link.
- **Stripe's state, read again.** `account.updated` makes Troupe read the account from Stripe and
  save what changed, under a row lock; the member can ask for the same at once.
- **Reminded when terms pay money.** When terms take effect, the members they pay a share or a
  fixed amount whose account isn't enabled are told to set it up.

## Alternatives considered

- **Custom accounts, with Troupe's own forms.** Troupe would take identity and bank details and
  pass them to Stripe: exactly what it must never see, and Troupe would have to keep up with
  every requirement Stripe adds.
- **Standard accounts.** Each member would run a full Stripe account of their own, with its own
  dashboard and terms, to receive a transfer: more than someone being paid a cut needs.
- **An account per project.** A member in several projects would onboard again for each, and
  Stripe would hold the same person several times.
- **Saving the event's account.** Events can come late, twice or out of order, so the newest is
  not always the last to arrive. Reading Stripe again makes any order end the same.
- **Asking for an account when someone applies or joins.** Too early: the terms may pay them in
  credit only, or never take effect.

## Consequences

- Troupe bears losses on members' accounts. They take no payments, only Troupe's transfers, so a
  loss can come only from a transfer Troupe reverses (#40).
- A member who moves to another country keeps their account's: Stripe can't change it, and v1
  offers no second account.
- Until `account.updated` arrives, Troupe's status lags Stripe's; the refresh covers the moment
  after onboarding, when it matters most.
- The countries Troupe can pay are read once per process, so a change at Stripe applies after a
  restart.
