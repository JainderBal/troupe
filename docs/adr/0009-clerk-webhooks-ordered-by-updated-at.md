# 0009: Clerk webhooks: mark each delivery once, apply a change only if newer

- Status: accepted
- Issue: #11

## Context

After a user's first sign-in (0008), Clerk is still where people change their email, name and
picture, and where they delete their account. Clerk reports these through Svix webhooks. Svix
delivers at least once, retries failures for about a day, can deliver two copies at once, and
does not keep deliveries in order. A deleted account must lose its personal data in Troupe,
while the projects it took part in keep pointing at it.

## Decision

- Check every delivery with Clerk's SDK (`verifyWebhook`) against the exact bytes received, before
  anything parses them. No signing secret means every delivery is refused; production requires it.
- Handle each delivery in one unit of work that first marks `(provider, svix-id)` in
  `processed_webhooks`. A repeat stops at the mark; a failure rolls the mark back so the retry
  runs. Marks are purged after 30 days.
- Apply a profile change only when Clerk's `updated_at` is newer than the stored
  `users.clerk_updated_at`, inside the upsert's `where`, so order and races cannot undo a newer
  change.
- On `user.deleted`, anonymize the row and keep it; never revive a deleted user. A deletion for an
  unknown user leaves an anonymized placeholder. Anonymizing records a `user.deleted` event.

## Alternatives considered

- **Treat a webhook as a ping and fetch the user from Clerk's Backend API.** Always current, but
  every delivery costs an API call and fails while Clerk is down, and a deleted user is only a 404.
- **Order by the Svix timestamp.** It is the time of the delivery attempt, not of the change, and
  each retry gets a new one.
- **Delete the row.** Memberships, tasks and payments would lose the user they point at.
- **Remember deliveries in memory or a cache.** Lost on restart, not shared between instances,
  and not part of the transaction that applies the change.

## Consequences

- One small row per delivery, kept for 30 days.
- A Clerk user id deleted once stays deleted in Troupe; Clerk does not reuse ids.
- Two changes with the same `updated_at` millisecond: the first to arrive wins.
- Clerk cannot reach `localhost`, so locally users come only from first sign-in unless a tunnel is
  set up.
