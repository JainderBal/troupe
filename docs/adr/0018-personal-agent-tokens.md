# 0018: Personal agent tokens, kept as peppered hashes, accepted only at /mcp

- Status: accepted
- Issue: #26

## Context

Creators bring their own Claude Code to Troupe. It runs on their computer, with their own Claude
account, and reaches Troupe's MCP endpoint (#27) over HTTP. Troupe must know whose agent is
calling and limit what it may do, without ever holding a Claude credential. Claude Code sends
fixed headers with every call (`claude mcp add --header "Authorization: Bearer …"`), so the
credential has to be one string a person can paste once and keep using.

A token that works like a password is worth stealing: from the database, from logs, from a
response kept by a cache or by the idempotency store (§8), or from a file committed by mistake.

## Decision

- **A personal token per computer or purpose**, made and revoked by the person in the web app.
  It acts as its person, `via: claude_code`, so everything it does is labelled as coming through
  their Claude Code, and the policy's agent allowlist decides what that may be.
- **`trp_<prefix>_<secret>`, in lowercase base32.** The unique 8-character prefix finds the row;
  the 32-character secret carries 160 random bits. The `trp_` start lets people and secret
  scanners recognize a token: the repository's gitleaks config has a rule for it.
- **Only an HMAC-SHA256 of the token is kept**, keyed with a pepper from the environment
  (`AGENT_TOKEN_PEPPER`), never the database, and compared in constant time. Production refuses
  to start without it.
- **Shown once.** The create response is `Cache-Control: no-store`, and the idempotency
  middleware keeps only that such a response ran: a retry with the same key gets 409
  `idempotency_response_not_kept` rather than a second token or the secret again.
- **Optionally limited to one project**, carried on the actor (`Actor.projectId`). `Authz`
  answers every other project as one that does not exist, and the reads across projects filter
  with the same `reaches` check.
- **Accepted only at `/mcp`.** The web API refuses any `trp_` credential before asking Clerk, and
  `/mcp` accepts nothing else. Each token has a rate limit of its own.
- **Ended by the person, by time, by leaving and by deletion**: revoking, an optional lifetime of
  up to 365 days, leaving the project a token is limited to, and deleting the account. Ended
  tokens are deleted 30 days later.

## Alternatives considered

- **OAuth for MCP**, with Troupe as the authorization server. It is where MCP is heading and
  would spare people a paste, but it means running an authorization server, dynamic client
  registration and refresh tokens, for one client that already takes a header. A token can be
  swapped for OAuth later without changing what an agent may do.
- **The web app's Clerk session.** Sessions last minutes and are refreshed by the browser;
  Claude Code cannot refresh one, and a stolen session would be a person, not an agent the policy
  can hold back.
- **A plain SHA-256 of the token.** With 160 random bits it cannot be guessed either way, but a
  copy of the database could confirm a token found elsewhere. The keyed hash costs nothing more,
  and a pepper rotated on purpose ends every token at once.
- **Scopes per token**, such as read-only. The allowlist already keeps everything that commits a
  person (terms, members, money) to the app, and a project limit covers the case of a token for
  one collaboration. Scopes can be added to the token later.

## Consequences

- Losing a token means making a new one: Troupe cannot show it again.
- Changing the pepper ends every token, which is the way to end them all at once.
- What an agent may do grows with the allowlist, one tool at a time (#27–#30), not with the token.
- Every token belongs to one person, so their Claude Code can never do more than they could in
  the app.
