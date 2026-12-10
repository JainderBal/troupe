# Failed refunds

**Alert:** `refunds_stuck`, "Refunds are stuck". It fires when a shared cost has been refunding for
more than an hour (`REFUND_LIMIT_MS`). A backer's refund has no alert of its own: its job failing
for good fires [`jobs_failed`](failed-jobs.md).

## What it means

Troupe gives money back in two places, each time less the part of Stripe's fee it bore, since
Troupe never pays Stripe's fees:

- **Shares of a shared cost** that ended before its money was released: cancelled by hand, or past
  its deadline before everyone paid
  ([DESIGN §54](../DESIGN.md#54-releasing-or-refunding-costs-44)). The cost is `refunding` until
  every paid share is refunded. Each share has a `contribution.refund` job, ten attempts from a
  minute apart, doubling (about eight and a half hours). It fails while Stripe hasn't settled the
  payment or the refund, and the hourly `cost.sweep` starts again each refund still waiting.
- **Backers' pledges,** when a campaign ends below its goal after charging, or a funded project is
  cancelled ([DESIGN §50](../DESIGN.md#50-charging-pledges-98),
  [§51](../DESIGN.md#51-cancelling-a-funded-project-99)). Each has a `pledge.refund` job, five
  attempts, which waits until the ledger has the payment's fee; `campaign.sweep` starts it again
  within the hour after that.

A share or a pledge counts as refunded once Stripe's refund events reach the ledger.

## Look

1. `corepack pnpm ops:status`. `Costs refunding:`, and any failed `contribution.refund` or
   `pledge.refund` jobs with their errors.
2. The shares still to give back:

   ```sql
   select c.id as cost_id, c.project_id, c.updated_at, s.id as contribution_id, s.status,
     s.amount_cents, s.currency, s.fee_cents, s.refund_id, s.paid_at
   from costs c
   join cost_contributions s on s.cost_id = c.id
   where c.status = 'refunding' and s.status = 'paid'
   order by c.updated_at;
   ```

   A share with a `refund_id` has its refund at Stripe, waiting for Stripe's events. One without
   has none yet: look at its job's error.

3. Backers' refunds waiting: pledges still paid whose campaign failed or whose project was
   cancelled.

   ```sql
   select p.id, p.campaign_id, p.amount_cents, p.refunded_cents, p.refund_id, p.updated_at,
     c.status as campaign, j.status as project
   from pledges p
   join campaigns c on c.id = p.campaign_id
   join projects j on j.id = c.project_id
   where p.status = 'paid' and (c.status in ('failed', 'cancelled') or j.status = 'cancelled')
   order by p.updated_at;
   ```

4. Stripe's events: `charge.refunded` and `charge.refund.updated` pending or failed hold every
   refund back ([webhook failures](webhook-failures.md)).

## Fix

- **Stripe's events stuck:** fix those first. Refunds finish as the events are handled.
- **The fee not in the ledger yet:** `ledger.fee` reads it once Stripe settles the payment. A
  payment only minutes old makes its refund wait; that is expected.
- **A job failed for good:** fix the cause, then retry it ([failed jobs](failed-jobs.md)), or wait
  for its sweep. The refund's key names its amount, so it is never made twice.
- **A disputed payment:** Troupe sends nothing back for it, and leaves it to the bank; the share is
  marked refunded all the same.
- Never refund by hand in Stripe's Dashboard. A full refund there makes Troupe pay Stripe's fee,
  and Troupe wouldn't mark the share or the pledge refunded until its events came in.

## Afterwards

`ops:status` should show no costs refunding. Backers are emailed what came back and what Stripe
kept; each share refunded shows in its project's activity.
