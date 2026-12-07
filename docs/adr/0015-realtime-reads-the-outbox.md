# 0015: Realtime streams read the outbox, woken by hints over LISTEN/NOTIFY

- Status: accepted
- Issue: #23

## Context

The web app should update what it shows as things happen: a message posted, a task moved, a
member who joined. It runs on several API instances behind a load balancer, while changes are
numbered by the relay in the worker (§10). A browser that drops its connection must catch up on
what it missed without reloading everything, and must never get an event twice or out of order.
Each person may see only some events (§10's audiences), and someone removed from a project must
stop receiving its events at once. `EventSource`, the browser's API for server-sent events,
cannot send an `Authorization` header.

## Decision

- **Server-sent events.** Updates flow one way, so a stream of server-sent events is enough, over
  plain HTTP, through proxies, with reconnection built into the browser.
- **Tickets.** A signed-in request gets a single-use ticket, valid for 30 seconds and kept as a
  hash, and the stream's URL carries it. Opening a stream deletes it.
- **The outbox is the source of truth.** Each stream keeps a position and reads the outbox's
  stream after it, filtering with `canSee`. The client resumes with the number of the last event
  it saw; when those events were purged, the stream says so (`reset`).
- **Hints.** Once the relay has numbered events, it sends the names of the streams that moved
  with `pg_notify`. Every API instance listens and wakes only the streams named. A hint carries
  no event, so a lost one costs a delay, never an event: each stream also catches up at its
  heartbeat.
- **Access is checked as the stream goes.** A project stream checks membership again at each
  membership event and each heartbeat, and closes when it ends. Streams also end after 15
  minutes, so a session that has ended stops streaming.

## Alternatives considered

- **WebSockets.** Two-way, which updates do not need. They also need their own authentication,
  proxy settings and a protocol for resuming.
- **Push the events themselves to instances (a broker, or the payload in NOTIFY).** Faster by one
  read, but each instance would have to order and deduplicate what it receives, and a message
  lost while a listener reconnects would be lost for good. NOTIFY payloads are also capped at
  8000 bytes.
- **A consumer queue for realtime, like the activity feed.** One job per event would add a queue's
  latency to every update, and a stream would still need the outbox to resume.
- **The session token in the URL.** Clerk tokens last a minute and would end up in proxy logs. A
  ticket is short-lived, single-use and worth nothing once used.

## Consequences

- Every update costs each open stream that it concerns one indexed read of the outbox. That is
  fine for project-sized audiences. A busy project with many viewers on one instance could share
  one read per stream later.
- Events reach browsers as soon as the relay numbers them, which is at most its polling interval
  and usually at once, since appends wake it.
- What a stream shows follows the viewer's membership at the time of reading, as in the activity
  feed.
- A client must ask for a new ticket for every connection. `EventSource`'s own reconnect gets a
  401 and stops.
