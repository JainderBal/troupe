# A compromised account

For when someone else may be signed in as a member: they report sign-ins, approvals or tokens
they didn't make, or their security log shows them. No alert fires for this; the member tells you.

## Stop it

1. **Clerk:** in Clerk's Dashboard, find the user and ban them. Clerk ends their sessions and
   refuses new sign-ins. Troupe checks a session token's signature and expiry rather than asking
   Clerk each time, so a token issued before the ban keeps working until it expires, within about
   a minute.
2. **Their agent tokens:** Clerk doesn't know about them, and a token outlives every session. Revoke
   them all, including any the intruder made:

   ```sql
   update agent_tokens
   set revoked_at = now()
   where user_id = (select id from users where clerk_user_id = '<Clerk user id>')
     and revoked_at is null
   returning id, prefix, name, created_at, last_used_at;
   ```

   No event is recorded for this, so their security log won't show it.

## See what happened

- **Their security log,** newest first: tokens made and first used, payout account changes, their
  approvals and role changes, and exports asked for
  ([DESIGN §60](../DESIGN.md#60-security-57)):

  ```sql
  select occurred_at, type, project_id, via, details
  from security_events
  where user_id = '<user id>'
  order by occurred_at desc
  limit 100;
  ```

- **What they did in projects,** kept for 30 days after it is relayed:

  ```sql
  select occurred_at, type, project_id, via
  from outbox_events
  where actor_id = '<user id>' and occurred_at > '<when it started>'
  order by occurred_at;
  ```

  `via` says whether it came from the web app or from Claude Code. What they did through a token
  is in `agent_tool_calls` as well ([a leaked agent token](leaked-agent-token.md)).

## Undo what it touched

- **Approvals:** a payout, a shared cost or a cancellation goes ahead only once every member
  approves it, so one account can't move money alone. Ask the member which approvals since were
  theirs. Until everyone has approved, another member can decline the payout or the cost, or
  counter the cost with a new version, which needs everyone again.
- **Their payout account:** an intruder can open the member's Stripe dashboard through Troupe.
  Look up `stripe_account_id` in `payout_accounts`, open that connected account in Stripe's
  Dashboard, and check its bank details with the member before anything else is sent to it.
  Troupe runs in Stripe's test mode, so no real money can move yet.
- **An export:** one they asked for waits 7 days for anyone with the member's session. Delete the
  intruder's:

  ```sql
  delete from data_exports
  where user_id = '<user id>' and created_at > '<when it started>'
  returning id, status, created_at;
  ```

- **Projects:** tell the owners of each project they acted in. Owners can change a role back,
  rotate a page link ([a leaked page link](leaked-page-link.md)) and decline what they don't want.
- **Data:** the intruder could read whatever the member can: their projects' plans, chat, files and
  applications. Whether the people in them must be told is a decision for whoever runs Troupe.

## Afterwards

Once the member has secured their email account, lift the ban in Clerk. They reset their password,
turn on two-step verification if the Clerk instance offers it, and make new agent tokens.
