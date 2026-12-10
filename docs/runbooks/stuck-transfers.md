# Stuck transfers

**Alert:** `transfers_stuck`, "Transfers are stuck". It fires when a transfer has failed, or when
one has been held for more than 14 days (`HELD_REMINDER_MS`).

## What it means

Once every member approves a payout, Troupe sends each member's part as a Stripe transfer to their
payout account ([DESIGN §55](../DESIGN.md#55-payouts-40)). A transfer that hasn't gone is one of:

- **Held:** the member's payout account can't receive money yet
  ([DESIGN §48](../DESIGN.md#48-payout-accounts-37)). They haven't finished Stripe's onboarding,
  or Stripe wants more details. The money stays in Troupe's balance for them. They were told when
  it was held, and reminded once at 14 days, and it goes by itself once Stripe enables their
  account.
- **Failed:** Stripe refused it. The `payout.send` job retries, ten attempts from a minute apart,
  doubling, and the hourly `payout.sweep` starts the sending again for each payout still approved
  or paying.

## Look

1. `corepack pnpm ops:status`. `Transfers held:` and `Failed:`.
2. The transfers, with their member's payout account:

   ```sql
   select t.id, t.payout_id, t.project_id, t.user_id, t.amount_cents, t.currency, t.status,
     t.last_error, t.created_at, t.held_reminded_at,
     a.status as account, a.requirements_due, a.disabled_reason
   from transfers t
   left join payout_accounts a on a.user_id = t.user_id
   where t.status in ('held', 'failed')
   order by t.created_at;
   ```

3. **Failed:** `last_error` has Stripe's error type and code. In test mode the usual one is
   `balance_insufficient`: Troupe's test balance doesn't have that much available yet. Test
   payments take a while to become available; ones made with the test card
   `4000 0000 0000 0077` are available at once.
4. **Held:** `account` and `requirements_due` say what Stripe still needs. An account Stripe shows
   as enabled while Troupe doesn't means its `account.updated` event wasn't handled: see
   [webhook failures](webhook-failures.md).

## Fix

- **Held:** nothing to do in Troupe. The member finishes Stripe's onboarding from their payout
  settings in the web app, and the transfer goes once Stripe enables the account. Nobody else can
  take held money: it waits for its member as long as it takes.
- **Failed:** fix the cause, then let the hourly sweep send it, or send it now by retrying its
  failed `payout.send` job ([failed jobs](failed-jobs.md)). The job lists the payout's transfers at
  Stripe before sending, and each transfer's key names its payout, member and amount, so nothing
  is sent twice.
- Never send a member's part by hand in Stripe's Dashboard: Troupe wouldn't know it went, and
  would send it again.

## When the money check finds problems

The daily money check reads each transfer sent in the 24 hours before it back from Stripe, the
first 200 of them, and reports each that differs:

- `missing`: Stripe has no transfer by that id. Look it up in Stripe's Dashboard, in test mode:
  deleting the account's test data is one way it happens.
- `amount_differs`: Troupe and Stripe disagree on what was sent. That is a bug: compare the
  payout's statement with Stripe's transfer before another payout goes.
- `reversals_differ`: Stripe has reversed more or less of it than Troupe knows. Usually a
  `transfer.reversed` event not handled yet ([webhook failures](webhook-failures.md)), or a reversal
  made by hand in Stripe's Dashboard.

The report also counts the transfers held and failed now; they are this runbook's alert.

## Afterwards

`ops:status` should show no failed transfers. Held ones leave the count as their members' accounts
are enabled. The alert stops for a held transfer only once it goes.
