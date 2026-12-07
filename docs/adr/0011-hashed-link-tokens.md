# 0011: Hashed link tokens, kept out of URLs

- Status: accepted
- Issue: #15

## Context

An invitation by email has to reach someone who may not have an account yet, so its link must
carry a secret: whoever holds the link can see the invitation and, after signing in with the
invited address, claim it. Agent tokens (#26) are the same kind of bearer secret. A secret that
is stored as it was sent can be read from a database backup; one that travels in a URL path or
query ends up in access logs, proxy logs and `Referer` headers.

## Decision

- Tokens are 32 random bytes from `crypto.randomBytes`, base64url (`newSecretToken`). Only their
  SHA-256 is stored, under a unique index, and lookups hash the presented token.
- Links carry the token in the URL fragment (`/invitations/claim#token=…`), which browsers do not
  send to servers or put in `Referer`.
- The web app sends the token to the API in a JSON body (`POST .../preview`, `POST .../claim`),
  never in a path or query string.
- A token is replaced when its invitation is resent, which stops the old link working.
- Holding the token is not enough to join: claiming also needs the signed-in user's verified
  address to be the invited one.

## Alternatives considered

- **Salted slow hashes (bcrypt, argon2).** They protect low-entropy passwords; a 256-bit random
  token cannot be guessed, and a slow hash would make each lookup a scan.
- **Signed tokens (JWT) with no stored state.** They cannot be revoked one by one, and resending
  would leave the old link valid until it expired.
- **`GET` routes with the token in the path**, as the issue first had it. Simple, but the token
  would be written to every log on the way.

## Consequences

- A lost link cannot be shown again; the owner resends the invitation.
- The same helper (`services/secret-tokens.ts`) serves agent tokens (#26).
