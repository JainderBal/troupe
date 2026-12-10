# A leaked page link

For when a project's page link, `<web>/p/<token>`, reaches people it wasn't meant for: it was for a
small group and got posted widely, or it is drawing spam applications or pledges. No alert fires
for this; the project's owners or its visit counts tell you.

## What it means

A project's page is unlisted: only its link finds it, and search engines are told to leave it out
([DESIGN §37](../DESIGN.md#37-the-project-page-92)). It shows the pitch, the organizers, the open
roles, the members who chose to be on it and the campaign, never the plan, an id, an email, a
referral code or Stripe's ids. So a leak shows what the team chose to pitch, and lets more people
apply and pledge. Owners decide every application, and a pledge is only charged if the campaign
reaches its goal.

## Rotate or close it

The project's owners do this, in Troupe; Claude Code can't
([DESIGN §35](../DESIGN.md#35-the-pitch-and-its-page-90)):

- **Rotate:** `POST /api/v1/projects/{projectId}/page/rotate` gives the page a new link. The old
  one is a 404 at once, the same 404 as a link that never existed.
- **Close:** `POST /api/v1/projects/{projectId}/page/close` takes the page down, with no
  applications or pledges through it, until an owner opens it again with the same link.

Both record an event for the members (`project.page_rotated`, `project.page_closed`).

## Look

- **Where it spread:** each member's link carries their referral code, and visits are counted per
  member per day ([DESIGN §42](../DESIGN.md#42-the-pitch-and-release-kit-52)). A jump on one
  member's count shows whose link went out:

  ```sql
  select day, member_id, visits
  from page_visits
  where project_id = '<project id>'
  order by day desc, visits desc
  limit 50;
  ```

- **Abuse:** the `page` and `pledge` rate limits hold per address. Repeated `429`s for the page's
  path in the service's logs mean one address kept trying; the logs write `:token` in place of the
  link's token.

## Afterwards

- Each member's kit shows their new link at once (`<web>/p/<new token>?ref=<code>`). They share it
  again where it should go; the old one stays dead.
- Owners decline the applications they don't want, as usual.
