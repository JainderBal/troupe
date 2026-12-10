# 0041: Accounts deleted here first, exports kept in Postgres

- Status: accepted
- Issue: #58

## Context

People own their data. Members and applicants have accounts, which Clerk signs in; backers and
buyers have none. #58 asks for an export of one's data, deletion of one's account, requests by
email from people without an account, and windows after which Troupe forgets what it no longer
needs, while money records stay whole, as the books and the law need. Three choices shape it: in
what order an account is deleted in Troupe and in Clerk, where an export waits until it is
downloaded, and how someone without an account shows an address is theirs.

## Decision

- **Troupe first, then Clerk.** `DELETE /api/v1/me` anonymizes the person and records
  `user.deleted` in one unit, the same way Clerk's webhook does (§13), and queues
  `identity.delete-user`, which deletes them in Clerk and is retried until Clerk answers. Once
  the unit commits, Troupe refuses their session, whatever Clerk does. Clerk's own webhook then
  finds them deleted already.
- **People anonymized, money kept.** The person's row stays, emptied of everything that
  identifies them, because income, ledger entries, costs, payouts and transfers point at it. Each
  feature that keeps per-person data deletes or ends it in its own consumer of `user.deleted`.
- **Exports as text in Postgres.** A job writes the archive, one JSON document, into
  `data_exports.archive`. The person downloads it with their own session, and it is deleted a
  week after it is ready. The email says it is ready and links to the web app, never to the file.
- **Requests confirmed by an emailed link.** Someone without an account gives an address and what
  they want. Troupe answers the same whatever the address and emails a link that works once, for
  a day, with its token in the URL's fragment. Confirming runs the request: an export answers with
  the archive, never stored or replayed; an erasure cancels the pledges still cancellable and
  removes the address from pledges, payments and invitations.

## Alternatives considered

- **Clerk first, then its webhook.** A failure between the two leaves someone who asked to be
  deleted still in Troupe, and Clerk being down stops the deletion. Deleting here first takes them
  out of Troupe at once, and leaves Clerk to a job that keeps trying.
- **A file in object storage, behind a signed link.** File storage is optional (§26), and a signed
  link works for whoever holds it. An archive is small text drawn from Postgres, and a download
  that needs the person's session has no link to leak.
- **The archive by email.** It would sit in a mailbox for good, a forward away from anyone.
- **Accounts for backers to ask from.** Backing needs no account (§49), and making one to be
  forgotten defeats the purpose. Reading the mailbox is proof enough, and it is already there.
- **Deleting money records.** Payments, refunds and transfers must be kept, and every project's
  ledger has to add up. Anonymizing the person keeps both.

## Consequences

- Until the job reaches Clerk, the person still exists there, but Troupe refuses them.
- A pledge locked by its deadline is still charged after an erasure, as agreed; its backer then
  gets no email about it, and Stripe keeps its own records of the payment.
- Daily briefs keep the names they were written with, as messages keep what they said.
- Exports take room in Postgres for a week: one at a time, and three a day per person.
- Webhook and Stripe event payloads are kept 30 days, not the 90 #58 named: the ledger keeps what
  money needs.
