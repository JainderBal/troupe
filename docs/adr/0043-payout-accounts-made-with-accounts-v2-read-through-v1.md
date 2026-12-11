# 0043: Payout accounts made with Accounts v2, read through v1

- Status: accepted
- Issue: #141
- Amends: [0029](0029-payout-accounts-stripe-collects-troupe-keeps-status.md)

## Context

[ADR 0029](0029-payout-accounts-stripe-collects-troupe-keeps-status.md) made members' payout
accounts with Accounts v1:

- `POST /v1/accounts` with `controller` properties;
- the `transfers` capability;
- Stripe's recipient service agreement for a member abroad.

Tried against a Stripe sandbox, Stripe refuses that request from a new Connect platform. It asks
for Accounts v2, `POST /v2/core/accounts`, instead, so no member could set up an account.

Facts from the sandbox, whose account is in Canada:

- **Recipients abroad need card payments.** A v2 account with the `recipient` configuration can ask
  for `stripe_balance.stripe_transfers` alone in Canada. In the US, the UK and France, Stripe
  refuses it unless the account also takes card payments
  (`capability_not_available_without_other_capability`). The recipient service agreement, which v1
  used for members abroad, can be signed only with Accounts v1.
- **An email is required.** Stripe refuses a recipient without a contact email.
- **v1 still reads v2 accounts.** `GET /v1/accounts/{id}` reads a v2 account in v1's shape, which
  is what Troupe's statuses come from:
  - the `transfers` capability;
  - `details_submitted` and `payouts_enabled`;
  - what's still required, by field name.

  v1's `account.updated` still reaches the Connect endpoint for these accounts.

- **Use v2 links.** v1's Account Links still work for a v2 account, but Stripe documents Account
  Links v2 for these accounts, and v2's dashboard link replaces v1's login links.
- **No v2 in stripe-mock.** Its latest version, v0.207.0, answers no v2 endpoint.

## Decision

- **Made with Accounts v2.** The account has:
  - the `recipient` configuration, asking only for `stripe_balance.stripe_transfers`;
  - the Express dashboard;
  - Troupe paying Stripe's fees and bearing losses (`defaults.responsibilities`);
  - Stripe collecting what it needs on its own pages;
  - the member's country and email, and `troupe_user_id` in its metadata.

  Troupe reads it with v1 straight after, so making an account returns the same shape as every
  later read.

- **Read through v1.** Accounts and `account.updated` stay on v1. Stripe documents both for v2
  accounts, and Troupe's four statuses are built on v1's shape. The statuses, the table and the
  webhook don't change.
- **Links with Account Links v2:** onboarding (`account_onboarding`), and the Express dashboard
  (`account_dashboard`). The dashboard link now expires as well, and then sends the member back to
  their payout settings.
- **A verified email first.** Stripe writes to the contact email, so it must be an address the
  member proved is theirs. Without one, Troupe answers 403 `email_unverified`, as invitations do,
  before calling Stripe.
- **Only where Stripe makes a recipient.** Stripe refusing a recipient in a country is 422
  `country_unsupported`, the same answer as where Stripe can't transfer. Troupe never asks for
  card payments to get around it: members would become merchants just to receive a cut.
- **A key per request.** The idempotency key is
  `payout-account:<user id>:<digest of country and email>`. The same request makes one account,
  however often it's sent at once. A different request gets its own key: after a refusal, or with
  a new email. v2 refuses a key reused with other parameters for 30 days, and v1 returned the
  first failure for 24 hours.
- **Failures name their request.** `stripe_failed` names Stripe's error type, code and request id,
  so the call can be found in Stripe's request logs. 5xx domain errors also log their detail.
  Stripe's own message stays out of both: it can quote part of the key, or another member's ids.

## Alternatives considered

- **Everything on v2, with thin events.** This would mean:
  - reading `requirements` and `configuration.recipient`, and listening to `v2.core.account[…]`
    events;
  - a second event destination and secret;
  - statuses rebuilt from v2's requirement entries, which have no `details_submitted`.

  Nothing is gained while Stripe documents v1 reads for v2 accounts.

- **Card payments for members abroad.** Stripe would make them merchants, and collect more about
  them, just so they can receive transfers. That's too much for someone paid a cut.
- **Keeping Accounts v1.** Stripe refuses it for new platforms.
- **Keeping v1's links.** They work today, but Stripe documents v2's for these accounts.

## Consequences

- **Members abroad may be refused.** From the Canadian sandbox, Stripe made recipients only in
  Canada. Which countries a live account can pay is Stripe's answer, given when the account is
  made.
- **A verified email is required.** A member who never verified their email can't set up an
  account.
- **stripe-mock can't test the v2 calls.** The adapter's tests check those requests through a
  recording HTTP client, and a sandbox checks that Stripe accepts them.
- **An unused account can be left behind.** Two different requests at the same moment make two
  accounts at Stripe, and Troupe keeps the first; the other stays unused.
