# 0027: Stripe events are stored first, then handled by a job

- Status: accepted
- Issue: #36

## Context

Stripe reports every money movement through webhooks: cards saved for pledges, charges made,
members' payout accounts verified, transfers paid (#37 onwards). A delivery can come late, twice
or out of order, and anyone can call the URL. Stripe expects an answer within seconds, and retries
a delivery that gets none, or an error, for up to three days. Handling an event will often mean
calling Stripe back and writing several records.

Stripe signs events on Troupe's own account and events on members' connected accounts with
different secrets, one per webhook endpoint. Troupe runs in Stripe's test mode only.

## Decision

- **Check, store, answer.** Each delivery's signature is checked against its endpoint's secret,
  over the raw body, with five minutes' tolerance. A good event is stored with the job that
  handles it, in one unit (ADR 0007), and Troupe answers 204 before any handling. A live-mode
  event is refused with 400 and never stored.
- **Two endpoints.** `/api/webhooks/stripe` takes events on Troupe's account, and
  `/api/webhooks/stripe/connect` events on connected accounts, each with its own secret. A Connect
  event must name its account, and a platform event must not.
- **One row per event.** Stripe's event id is the key of `stripe_events` and of the job, so a
  repeat delivery changes nothing.
- **Handlers run in the job.** The job runs, outside any unit, the handlers features register for
  the event's type. With none, the event is ignored. A failing handler is retried with doubling
  backoff for about four hours; the event keeps each failure's error, and is failed after the last
  attempt.
- **Handlers are safe to repeat.** They read the current state of what the event is about, from
  the payload or from Stripe, before acting, so they can run twice and in any order.
- **Replays by hand.** An operator can run an event's handlers again (`pnpm stripe:replay`); an
  event Troupe doesn't have is read back from Stripe first.
- **Two ports.** Checking deliveries needs only the signing secrets (`PaymentWebhooks`); calling
  Stripe needs the key (`Payments`), as Clerk's webhooks and sign-in are apart.

## Alternatives considered

- **Handling in the request.** Stripe would wait on Troupe's calls to Stripe and on its database.
  A slow handler would make Stripe deliver the event again while the first delivery still runs.
- **Letting Stripe retry.** Answering 500 when a handler fails needs no table, but Troupe would
  see none of the retries, and an event Stripe gives up on after three days would leave no trace.
  A stored event shows its last error and can be replayed.
- **One endpoint for both kinds.** It would have to try both secrets on every delivery, and
  couldn't tell which kind of event to expect.
- **Handling events in order.** Stripe promises no order, and a failing event would hold up every
  later one. Handlers read the current state instead.
- **Keeping live-mode events, marked.** Troupe never handles live money, so it never stores a
  live event to handle.

## Consequences

- An event whose handler keeps failing waits, failed, until an operator fixes the cause and
  replays it. The logs show each failure, and the event its last error.
- A handler that can't safely run twice is a bug: an attempt can run again after a timeout, and a
  replay runs it again by design.
- An event whose last attempt never ends, because the worker stopped in the middle of it, stays
  pending, and needs a replay.
- A payload can name the people who paid. Events processed or ignored are deleted after 30 days,
  as long as Stripe keeps them; what Troupe needs is in the records their handlers wrote.
