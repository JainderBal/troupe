# A leaked agent token

For when a member's agent token, `trp_<prefix>_<secret>`, may be in someone else's hands: pushed
to a repository, pasted in a chat, or caught in a screenshot or a shell history. No alert fires for
this; the member, a secret scanner or someone who found it tells you.

## What it means

Whoever holds the token can act as its member through Claude Code at `/mcp`, within what the
member may do and within the token's project, if it is limited to one
([DESIGN §28](../DESIGN.md#28-agent-tokens-26)). It works nowhere under `/api`. It can't do what
only people do: accept applicants, agree terms, approve deliveries, approve or move money
([ADR 0021](../adr/0021-agents-propose-people-decide.md)). Money tools only read. So the harm is
what the member's Claude Code could do: read their projects, post in chat, move and propose tasks,
write notes.

## Revoke it now

1. **The member** revokes it in Troupe: in the web app's token list, found by its prefix
   (`trp_k7mq2xwd`), or with `DELETE /api/v1/me/tokens/{tokenId}` and their own session. It is
   refused from the next call (`agent_token_revoked`), and their security log records
   `agent_token.revoked`.
2. **If the member can't be reached** and the token may be in use, revoke it in the database, by
   the 8 characters after `trp_`:

   ```sql
   update agent_tokens
   set revoked_at = now()
   where prefix = '<prefix>' and revoked_at is null
   returning id, user_id, name, project_id, last_used_at;
   ```

   It is refused from the next call too, but no event is recorded, so their security log won't
   show it. Tell the member.

Deleting the leaked copy doesn't make it safe, and neither does rewriting a repository's history:
revoking does.

## See what it did

- **When it was used:** `last_used_at` above, to the minute, and `agent_token.first_used` in the
  member's security log.
- **Its calls,** kept for 90 days:

  ```sql
  select created_at, tool, project_id, outcome, error_code
  from agent_tool_calls
  where token_id = '<token id>'
  order by created_at desc
  limit 200;
  ```

- **What changed:** everything done through Claude Code is recorded as `via: claude_code`, and the
  activity feed says so. The events since the leak, kept for 30 days after they are relayed:

  ```sql
  select occurred_at, type, project_id
  from outbox_events
  where actor_id = '<user id>' and via = 'claude_code' and occurred_at > '<when it leaked>'
  order by occurred_at;
  ```

The member undoes what needs undoing, by hand: a message, a task moved, a proposal or a note. Tell
the owners of any project it touched.

## Afterwards

- The member makes a new token and puts it only in Claude Code's settings
  ([the creator guide](../creator-guide-claude-code.md)), and limits it to one project if that is
  all it needs.
- In Troupe's own repository, CI's gitleaks scan fails any branch that holds a token, by its
  `troupe-agent-token` rule.
- If `AGENT_TOKEN_PEPPER` leaked along with a copy of the database, set a new one in the service
  and deploy. Every token's hash then stops matching, so every token stops working at once, and
  every member makes a new one.
