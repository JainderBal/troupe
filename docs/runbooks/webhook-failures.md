# Webhook failures

**Alert:** `webhooks_stuck`, "Stripe's events are stuck". It fires when one of Stripe's events has
waited more than 15 minutes to be handled (`WEBHOOK_LAG_LIMIT_MS`), or when any has failed.

## What it means

Troupe stores each of Stripe's webhooks, answers 204, and handles it in the `stripe.event` job
([DESIGN §46](../DESIGN.md#46-stripes-webhooks-36)). A handler that throws is retried 30 seconds
later, then a minute, doubling, for ten attempts over about four hours. Meanwhile the event stays
`pending`, with its attempts and last error. After the tenth it is `failed`, and nothing tries again
until someone replays it. Stripe never sends it again, since Troupe already answered.

Until it is handled, Troupe doesn't know what the event says: a payment missing from the ledger, a
pledge or a share of a cost not marked paid, a payout account's new status, or a transfer's.

## Look

1. `corepack pnpm ops:status`. `Stripe's events waiting:` and `Failed:`.
2. The events and why they failed:

   ```sql
   select id, type, endpoint, account, status, attempts, last_error, received_at
   from stripe_events
   where status in ('pending', 'failed')
   order by received_at
   limit 20;
   ```

   `last_error` is `<handler>: <message>`, naming the handler that threw.

3. Pending with 0 attempts means the job hasn't run. Check that a worker is running, and whether
   the `stripe.event` job itself failed ([failed jobs](failed-jobs.md)).
4. Pending with attempts means a handler keeps failing, and is still being retried. Its error
   says whether calling Stripe failed or Troupe's own code did.

## Fix

- **Stripe down or slow:** pending events retry by themselves. Wait, and replay any that failed
  once Stripe is back.
- **A bug in a handler:** fix it and deploy, then run each failed event's handlers again. Set the
  service's `STRIPE_SECRET_KEY` (test mode, `sk_test_…`) in your shell as well as the database:

  ```bash
  corepack pnpm stripe:replay evt_…
  ```

  A replay runs the handlers whatever the event's status, and prints how it ended. Handlers read
  the current state before acting, so running one twice never counts money twice. It is a last
  attempt: if it fails, the event stays failed and nothing retries it.

- **An event Troupe never got,** as when the service was down longer than Stripe kept trying: the
  same command reads it back from Stripe and stores it first. Add `--account acct_…` for an event
  on a member's connected account.

## When the money check finds mismatches

The daily money check sums the day's reconciliations: each day at 04:23 UTC, `ledger.reconcile`
compares each project's ledger with Stripe's payments of the last three days
([DESIGN §47](../DESIGN.md#47-the-ledger-39)). It records any payment the ledger lacks, as its
webhook would have, and reports late ones as `recorded late`. What still differs is a mismatch,
and the project's owners are told.

```sql
select project_id, created_at, checked, recorded, mismatches
from reconciliations
where created_at > now() - interval '1 day' and jsonb_array_length(mismatches) > 0;
```

Each mismatch has a `code` and a sentence for owners:

- `not_recorded`: a payment the ledger couldn't record. Look for its events among those failed
  above.
- `fee_pending`: Stripe hasn't given the payment's fee a day after it. It usually settles by
  itself, and the next reconciliation finds it.
- `amount_differs`, `refunds_differ`, `dispute_differs`: the ledger and Stripe disagree. Replay the
  payment's latest events (`payment_intent.succeeded`, `charge.refunded`, `charge.dispute.*`). If
  they still disagree, it is a bug: the ledger is only changed by its handlers, never by hand.

An owner can reconcile their project again at once, with
`POST /api/v1/projects/{projectId}/reconciliations`.

## Afterwards

`ops:status` should show no events waiting or failed. The alert stops at the next watch.
