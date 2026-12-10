# Failed pledge charges

**Alert:** `pledge_charges_failed`, "Backers' charges failed". It fires while any pledge is
`payment_failed`: charged at its deadline, refused, and not yet paid.

## What it means

When a campaign reaches its goal by its deadline, Troupe charges each pledge's saved card
([DESIGN §50](../DESIGN.md#50-charging-pledges-98)). A charge that is declined, or whose bank
wants the backer there (`authentication_required`), makes the pledge `payment_failed`. Its backer
is emailed `pledge-payment-failed`, with a new link, and has until the end of the campaign's week
to pay through Checkout. When the week is over, the campaign sweep drops each pledge still unpaid,
takes its card off and emails its backer.

So the alert is mostly news: cards fail, and the week is how backers fix it. What needs a look is
many failing at once, or with an unusual code, which points at Troupe or Stripe rather than at the
cards.

## Look

1. `corepack pnpm ops:status`. `Pledges whose charge failed:`.
2. Which, why, and how long is left to pay:

   ```sql
   select p.id, p.campaign_id, p.amount_cents, p.charge_failure, p.pay_attempts, p.updated_at,
     c.status as campaign, c.collect_until
   from pledges p
   join campaigns c on c.id = p.campaign_id
   where p.status = 'payment_failed'
   order by c.collect_until, p.updated_at;
   ```

   `charge_failure` is Stripe's error code alone, never anything about the card. `card_declined`,
   `expired_card` and `authentication_required` are the backer's to fix; `card_error` means Stripe
   gave no code. `pay_attempts` counts the times the backer opened Checkout to pay.

3. Did the emails go? The address isn't kept once an email is finished, so count them:

   ```sql
   select status, error, count(*)
   from emails
   where template = 'pledge-payment-failed' and created_at > now() - interval '8 days'
   group by status, error;
   ```

## Fix

- **The backers' cards:** nothing to do. The email asks them to pay, and the week's end settles the
  campaign either way.
- **Emails not sent:** a backer who never got the link can't pay, and there is no other way to
  reach them. Fix email first ([email bounces](email-bounces.md)). With email turned off
  (`EMAIL_MODE=disabled`), backers whose charge failed are never told.
- **Many failed with the same unusual code:** a bug or an outage at Stripe. Troupe can't charge a
  `payment_failed` pledge again by itself, since only its backer can pay it now. The fix has to
  land before the week ends; until then the sweep keeps the pledges as they are.

## Afterwards

The count drops as backers pay, and the alert stops once the week's end has dropped the rest. A
campaign that ends below its goal refunds its paid pledges, less Stripe's fee
([failed refunds](failed-refunds.md)).
