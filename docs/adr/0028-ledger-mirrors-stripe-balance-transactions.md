# 0028: The ledger mirrors Stripe's balance transactions

- Status: accepted
- Issue: #39

## Context

Money comes into a project in three ways: backers' pledges charged at the deadline (#98), sales
of the finished thing (#38), and income a member settles up (#100). A payout (#40) splits it by
the agreed cuts, so Troupe needs a record of every payment that matches Stripe to the cent: after
Stripe's fee, whole, partial and failed refunds, disputes lost and won, and a payment Stripe
converted from the payer's currency.

Stripe reports all of it through webhooks, which can be lost, or come twice or out of order (ADR
0027). The fee isn't always known when the payment succeeds. The terms can change while a project
runs, and a payment counts under the agreement in force when it was paid.

## Decision

- **Income once per payment.** Each PaymentIntent Troupe creates carries a tag in its metadata:
  the project, the kind of income, the revenue source, what it pays for, and the ref code of the
  member who brought the payer. Income is recorded once Stripe says the payment succeeded, unique
  by PaymentIntent and by charge, with the version of the agreement in force when it was paid.
- **Entries mirror balance transactions.** Each balance transaction Stripe makes for a charge (the
  payment, each refund and failed refund, each dispute's withdrawal and reinstatement) gives one
  entry for its amount and one for its fee, skipping zeros, unique by balance transaction and
  kind. An income's entries add up to what Stripe holds of it.
- **In the currency Stripe settled.** Entries are in the settlement currency, and the income also
  keeps what the payer paid. A project holds each currency apart; Troupe never converts.
- **Read Stripe, then write.** Each event, job and reconciliation reads the payment or charge
  afresh from Stripe, outside any unit, then writes, in one unit, only the entries the ledger
  lacks. Repeats and order don't matter.
- **Append-only.** A trigger refuses any update or delete of an entry; a correction is a new one.
- **Reconciled daily.** Every day, Stripe's payments of the last three days are compared with the
  ledger: what's missing is recorded and what's behind is synced. What still differs is kept as a
  mismatch, and the project's owners are told. An owner can run the same for their project at any
  time.
- **Split at payout, not at payment.** The ledger records what came in. How it is split is the
  payout's job (#40), by the agreement each income recorded.

## Alternatives considered

- **One entry per payment, with its net.** Simpler, but Troupe would compute refunds, disputes
  and returned fees itself, and could drift from Stripe's figures. Mirroring balance transactions
  turns "the ledger matches Stripe" into a sum.
- **Applying events' payloads.** A payload is what was true when the event was made, so an older
  one arriving late would roll a charge back. Reading the current state makes handlers safe to
  repeat in any order.
- **`charge.updated` for the fee.** Stripe sends it for every change to a charge. A job that looks
  again until the balance transaction exists reads Stripe only for the payments that need it, and
  doesn't depend on one more event arriving.
- **Converting to one currency.** Troupe would need exchange rates and would differ from Stripe,
  which already converts to the settlement currency when the payer pays.
- **Splitting each payment as it lands.** Who earns what depends on deliveries and costs known
  only at a payout (#40); splitting early would mean reversing it.
- **Webhooks alone.** A lost webhook or a failing handler would leave the ledger short without
  anyone knowing.

## Consequences

- Every event costs calls to Stripe, and a reconciliation one list of payments, the latest 1,000,
  plus calls for each it records or syncs. Busier projects would need the list paged further.
- A payment Troupe didn't tag is never recorded. One with a malformed tag is reported to the
  project it names, if any, as a mismatch.
- Income can't be removed, so a project that has taken money can't be deleted.
- A project can hold money in several currencies, and a payout handles each apart.
- Troupe's own movements, costs paid in, released and repaid, and transfers to members, are
  entries of their own kinds, which #40, #43 and #44 record.
