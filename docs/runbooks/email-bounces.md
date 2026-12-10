# Email bounces

**Alert:** `emails_failing`, "Emails are failing". It fires when an email failed in the last 24
hours, or an address was added to the suppression list in that time because it bounced or
complained.

## What it means

Troupe sends email through Resend, in the `email.send` job: six attempts, 30 seconds apart,
doubling ([DESIGN §11](../DESIGN.md#11-email-delivery-9)). Network errors, 408, 409, 429 and 5xx
are retried. Any other refusal fails the email at once, as does the last attempt. A failed email is
never sent, and in production its address and content are cleared once it fails, so it can't be
sent again. Whatever it said is still in the app, as a notification or on the page it pointed to.

Troupe doesn't hear about bounces or complaints yet: no Resend webhook is connected, so nothing
adds an address to the suppression list for them, and that half of the alert stays quiet. Resend's
dashboard shows them.

## Look

1. `corepack pnpm ops:status`. `Emails, last day:`.
2. Why they failed:

   ```sql
   select template, error, count(*)
   from emails
   where status = 'failed' and created_at > now() - interval '1 day'
   group by template, error
   order by count(*) desc;
   ```

   `error` has the HTTP status and Resend's error name, never its message, which can quote the
   address.

3. Every email failing alike, with 401 or 403, is the key or the sending domain. One template, or a
   few, is that email: its content or its addresses.
4. Resend's dashboard lists what it took, and what bounced or was marked as spam.

## Fix

- **The key or the domain:** `RESEND_API_KEY` is wrong or revoked, or `EMAIL_FROM` isn't on a
  domain Resend has verified. Fix it in the service's settings and deploy. Emails queued from then
  on go out; the failed ones are lost.
- **Rate limits (429):** they are retried. Many in a row mean the plan's sending limit; the free
  plan allows a set number a day.
- **An address that bounces:** stop emailing it by adding its hash to the suppression list, as a
  bounce would:

  ```sql
  insert into email_suppressions (recipient_hash, reason, created_at)
  values (encode(sha256(convert_to(lower(trim('<the address>')), 'UTF8')), 'hex'), 'bounced', now())
  on conflict (recipient_hash) do nothing;
  ```

  Emails to it are skipped from then on, and the alert counts it for a day. Type the address only
  into the query, never into a note or a ticket. To take it off again, delete the row with the
  same hash.

## Afterwards

The alert counts the last 24 hours, so it stops a day after the last failure. A Resend webhook
that suppresses bounced and complaining addresses by itself is still to build.
