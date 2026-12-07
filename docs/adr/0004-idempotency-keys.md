# 0004: Idempotency keys: claim, then store after

- Status: accepted
- Issue: #6

## Context

A create must not run twice when the client sends it twice: a double-clicked submit, a phone
that retries on a flaky network, or Claude Code retrying a tool call. The `Idempotency-Key`
header (IETF draft, popularised by Stripe) lets the client name one action. Troupe has to decide
where the key's record lives relative to the route's transaction, what it stores, and what
duplicates and failures get back.

## Decision

- One middleware handles every POST under `/api` that carries the header. Features do nothing.
- The key is claimed in its own statement, outside the route's unit of work, with a 60-second
  lease. The route runs. A 2xx response is then stored and replayed for 24 hours; any other
  response releases the key.
- A duplicate that arrives while the first request runs gets 409 with `Retry-After: 1`. The same
  key with a different method, path, query or body gets 422.
- A key belongs to a scope (the user, else the client address) and is bound to a fingerprint (a
  SHA-256 of the method, path, query and body).

## Alternatives considered

- **Claim and store inside the route's transaction.** Exactly once, even across crashes. But
  the unit of work re-runs the whole unit after a serialization failure, and the middleware
  cannot call Hono's `next()` twice. Hono also turns errors into responses before the middleware
  sees them, so the outer transaction would have to be rolled back by hand. It would hold a
  transaction for the whole request, and a nested unit that asks for serializable would silently
  join a read committed one.
- **Make duplicates wait** on the key instead of answering 409. Friendlier, but every waiting
  duplicate holds a pooled connection for as long as the first request runs.
- **Store every response, errors included** (as Stripe does). A retry after fixing the cause
  (being added to the project, reloading a stale version) would then replay the old error until
  the key expired.

## Consequences

- If the process dies after the route commits but before the response is stored, the key stays
  claimed until its lease ends, and a retry after that runs the request again. The window is a
  few milliseconds. Payment features (#38–#40) also send their own idempotency keys to Stripe,
  so even that retry cannot charge or transfer twice.
- Each keyed POST adds a row; `purgeExpired` deletes expired keys on a schedule (#7).
- Anonymous callers share a scope per client address. A replay needs both the key and the exact
  request, so a stranger behind the same address cannot read someone else's response without
  already knowing what was sent.
