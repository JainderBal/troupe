# 0025: Page tokens travel in the link's path and are stored as is

- Status: accepted
- Issue: #90

## Context

A project's page (#90) is where its pitch reaches people: the organizer shares the link on their
own channels, in a bio or an automatic DM reply, and anyone who opens it reads the description
and the pitch video. v1 lists no projects anywhere, so the link is the only way in, and it must
be hard to guess. It must also be easy to share again: an owner copies it into a new post weeks
later.

Invitation and agent tokens ([ADR 0011](0011-hashed-link-tokens.md)) are hashed and kept out of
URLs because holding one lets you do something. A page token only lets you read what the
organizer chose to make public.

## Decision

- A token is 128 random bits from `crypto.randomBytes`, base64url: 22 characters
  (`newPageToken`). It is not the project id, which is a UUIDv7 and so gives away when the
  project was made, and which can never change.
- It is stored as is, under a unique constraint (`projects_page_token_key`), so owners can see
  their link again (`GET /api/v1/projects/{projectId}/page`).
- It travels in the link's path: `{webUrl}/p/{token}`.
- Rotating it replaces it, and the old link stops working at once. Closing the page stops the
  link until an owner opens the page again.
- Only owners get it from the API. Troupe never writes it to a log line, an event or the
  activity feed.

## Alternatives considered

- **Hashed, as in ADR 0011.** Owners could never see their link again: they would have to rotate
  it to share it, and break every link already posted.
- **In the fragment.** A fragment never reaches a server, so nothing served for the link (a
  preview card, say) could know which page was meant. Apps that pass links along also handle
  fragments unevenly.
- **The project id, or a name the organizer picks.** The id gives away when the project was made
  and can't be rotated. A chosen name can be guessed, and v1 has no public directory to guess
  from on purpose.

## Consequences

- A database backup holds working page links. They show only what is public by design, and an
  owner can rotate one at any time.
- Access logs and `Referer` headers on the way to the page may hold its token, with the same
  exposure.
- The public page (#92) looks the token up as it is, and answers 404 alike to a closed page, a
  rotated link and a token that never existed.
