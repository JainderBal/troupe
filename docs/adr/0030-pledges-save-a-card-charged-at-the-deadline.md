# 0030: Pledges save a card, charged at the deadline

- Status: accepted
- Issue: #97

## Context

Backing is all or nothing: a backer's money moves only if pledges reach the goal by the deadline,
which can be up to 60 days after the campaign launches. Backers come from a link in someone's bio,
so most have no Troupe account and expect to pledge in a minute. Troupe must never see a card, and
runs Stripe in test mode only.

Stripe can take money later in three ways: authorize a card now and capture the payment later,
charge it now and refund it if the goal isn't reached, or save the card now and charge it later
without the backer there (off-session).

## Decision

- **Save the card through Checkout, in setup mode.** Each pledge makes a Stripe customer for the
  backer and a Checkout in setup mode, for cards only, that lasts an hour. Stripe's page takes the
  card and any authentication the bank asks for when it is saved, so a later charge is less
  likely to need the backer. Troupe keeps Stripe's ids (the customer, the SetupIntent and the
  card's `pm_…`), never the card.
- **Pending until Stripe says so.** The pledge is pending while its Checkout is open, and becomes
  active when Stripe's webhook says the Checkout is complete: Troupe reads it back from Stripe
  rather than trusting the event, and finds the saved card there.
- **Charged at the deadline.** If active pledges reach the goal, #98 charges each saved card
  off-session; if not, every card is taken off. Pledges close an hour before the deadline, the
  longest a Checkout lasts, so no Checkout is still open when it passes.
- **No account to back.** A backer gives an email and gets their own link to see or cancel the
  pledge, kept as a hash (ADR 0011). Cancelling takes the card off in Stripe, from a job queued in
  the same unit.

## Alternatives considered

- **Authorize now, capture at the deadline.** A card authorization lasts about a week, far less
  than a campaign, and holds the backer's money all that time.
- **Charge now, refund if the goal isn't reached.** Money would move before anyone knows the
  project is funded, a failed campaign would end in a wave of refunds that take days to reach
  backers, and Stripe keeps its fee on a refund.
- **Troupe's own card form, with Stripe Elements.** Backers would stay on the project page, but
  Troupe would build and secure the form and its authentication steps; Checkout's page does both,
  and still never shows Troupe the card.
- **A payment link, or Checkout in payment mode.** Both charge at once.
- **Signing in to back.** Most fans arriving from a link would leave rather than make an account;
  an email and a link are enough to see and cancel a pledge.

## Consequences

- A funded campaign can collect less than was pledged: at the deadline some cards will be
  declined, expired or need their owner. #98 emails those backers to complete payment within 7
  days.
- The goal counts active pledges, which are promises, not money in hand.
- A saved card stays on the backer's Stripe customer until the pledge is charged, cancelled, or
  let go when the goal isn't reached.
- Each pledge makes a customer and a Checkout in Stripe, so pledges are limited per address.
- Until Stripe's webhook arrives, a pledge stays pending, holding its reward until an hour after
  its Checkout ends.
