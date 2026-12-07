# 0008: Bearer Clerk sessions, local user records

- Status: accepted
- Issue: #10

## Context

Clerk signs people in. The web app and the API run on different hosts, and creators' data
(memberships, tasks, money) must point at users that Troupe controls, outliving any change on
Clerk's side. Every request has to say who is calling, cheaply, and a request must never be
mistaken for someone else's.

## Decision

- The web app sends Clerk's session token as `Authorization: Bearer`. The API reads only that
  header, never cookies, and checks the token with Clerk's SDK: signature, expiry, not-before and
  the `azp` origin. `CLERK_JWT_KEY` lets it check without calling Clerk.
- Troupe keeps its own `users` table keyed by `clerk_user_id`. A user is created on their first
  signed-in request from Clerk's Backend API (insert, or do nothing on a conflict, then read), and
  webhooks (#11) keep the row current afterwards.
- `/api/v1` is deny-by-default: only listed public paths work signed out, and an OpenAPI-driven
  test checks every operation against that rule.
- Outside production a development provider (`X-Dev-User`) replaces Clerk; configuration refuses
  it in production.

## Alternatives considered

- **Clerk's `__session` cookie.** It does not reach the API on another host, and accepting a
  cookie would open the API to cross-site request forgery.
- **Create users only from the `user.created` webhook.** The first request after sign-up can
  arrive before the webhook does, so the app would fail right after sign-up.
- **Put profile fields in the session token** (Clerk's session token customization). It needs
  dashboard setup, and the fields go stale until the token is refreshed; the record is needed only
  once per user.
- **Verify JWTs with our own code.** Clerk's SDK already handles key rotation, JWKS caching and
  token categories; reimplementing them adds risk for no gain.

## Consequences

- Every signed-in request costs one indexed lookup by `clerk_user_id`.
- Without `CLERK_JWT_KEY`, a token signed with a key Troupe has not seen makes the SDK refetch the
  JWKS; with it, no request depends on Clerk being up.
- A Clerk outage makes routes that need a user answer 502; public routes are unaffected.
