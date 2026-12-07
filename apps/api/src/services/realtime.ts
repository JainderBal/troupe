import { RateLimited } from '../domain/errors.js';
import {
  canSee,
  type DomainEvent,
  projectStream,
  userStream,
  type Viewer,
} from '../domain/events.js';
import {
  HEARTBEAT_MS,
  MEMBERSHIP_EVENT_TYPES,
  parseStreamPosition,
  STREAM_MAX_AGE_MS,
  type StreamEndReason,
  type StreamStart,
  streamStart,
  TICKET_TTL_MS,
  ticketInvalid,
} from '../domain/realtime.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { RealtimeHub } from '../ports/realtime.js';
import type { OutboxRepository } from '../repositories/outbox.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { StreamTicketRepository } from '../repositories/realtime.js';
import { assertWebActor, type Authz } from './authz.js';
import { hashSecretToken, newSecretToken } from './secret-tokens.js';

/** Events read from the outbox at a time while a stream catches up. */
const PAGE_SIZE = 100;

/**
 * Streams one person may hold open on one instance: a tab follows a project and its own events,
 * so this allows many tabs, while a script opening stream after stream is cut off.
 */
export const MAX_STREAMS_PER_USER = 20;

export interface RealtimeServiceDeps {
  readonly tickets: StreamTicketRepository;
  readonly outbox: OutboxRepository;
  readonly memberships: MembershipRepository;
  readonly authz: Authz;
  readonly hub: RealtimeHub;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Default `HEARTBEAT_MS`; shorter in tests. */
  readonly heartbeatMs?: number;
  /** Default `STREAM_MAX_AGE_MS`; shorter in tests. */
  readonly maxAgeMs?: number;
}

/** A ticket to open one stream, shown once. */
export interface IssuedTicket {
  readonly ticket: string;
  readonly expiresAt: Date;
}

/** What a stream follows: a project the viewer is in, or the viewer's own events. */
export type StreamTarget =
  { readonly kind: 'project'; readonly projectId: string } | { readonly kind: 'user' };

/**
 * What a stream sends: `ready` first; then the events its viewer may see, by their number in the
 * stream, and heartbeats with where it is; and `closed` when the server ends it. Every message but
 * an event carries the position, the number to resume after.
 */
export type StreamMessage =
  | {
      readonly kind: 'ready';
      readonly stream: string;
      readonly position: number;
      readonly reset: boolean;
      readonly heartbeatMs: number;
    }
  | { readonly kind: 'event'; readonly sequence: number; readonly event: DomainEvent }
  | { readonly kind: 'heartbeat'; readonly position: number }
  | { readonly kind: 'closed'; readonly position: number; readonly reason: StreamEndReason };

/** An opened stream, before it sends anything. */
export interface RealtimeStream {
  /** `project:<id>` or `user:<id>`. */
  readonly stream: string;
  readonly userId: string;
  readonly start: StreamStart;
  /**
   * The stream's messages, until it closes or `signal` aborts (the client went away). Call it
   * once: the stream only counts as open, and only hears new events, while this runs.
   */
  messages(signal: AbortSignal): AsyncGenerator<StreamMessage, void, undefined>;
}

/** One open stream on this instance. */
class Follower {
  readonly stream: string;
  readonly userId: string;
  /** The project followed, or null for the viewer's own events. */
  readonly projectId: string | null;
  viewer: Viewer;
  /** The last number handled, seen or not: the stream resumes after it. */
  position: number;
  #woken = false;
  #interrupt: (() => void) | undefined;

  constructor(stream: string, projectId: string | null, viewer: Viewer, position: number) {
    this.stream = stream;
    this.userId = viewer.userId;
    this.projectId = projectId;
    this.viewer = viewer;
    this.position = position;
  }

  /** Asks for a catch-up now. One in progress is followed by another. */
  wake(): void {
    this.#woken = true;
    this.#interrupt?.();
  }

  /** Clears a pending wake-up, before a catch-up that will see what it was for. */
  takeWake(): void {
    this.#woken = false;
  }

  /** Waits `ms`, until woken or `signal` aborts; not at all if a wake-up is pending. */
  sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (this.#woken || signal.aborted || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        this.#interrupt = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
      this.#interrupt = done;
    });
  }
}

function tooManyStreams(): RateLimited {
  return new RateLimited(
    'too_many_streams',
    'You have too many live updates open. Close some tabs, then try again.',
    30,
  );
}

/**
 * Realtime (#23): the web app follows a project, or the signed-in person's own events, over a
 * stream of the events they may see. The outbox is the source of truth: a stream keeps its
 * position and reads the outbox after it, so each event arrives once and in order, also after a
 * reconnect (`lastEventId`) within the events' retention. The relay's hints only say when to read.
 *
 * A project stream checks its viewer again at each membership event and each heartbeat: someone
 * removed gets their own `member.left`, then the stream closes as `access_ended`. Streams last
 * `STREAM_MAX_AGE_MS` and end at shutdown; the client then reconnects with a new ticket.
 */
export class RealtimeService {
  readonly #deps: RealtimeServiceDeps;
  readonly #heartbeatMs: number;
  readonly #maxAgeMs: number;
  /** Open streams on this instance by the stream they follow, to wake on hints. */
  readonly #followers = new Map<string, Set<Follower>>();
  /** How many streams each person has open here. */
  readonly #openByUser = new Map<string, number>();
  #closing = false;

  constructor(deps: RealtimeServiceDeps) {
    this.#deps = deps;
    this.#heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
    this.#maxAgeMs = deps.maxAgeMs ?? STREAM_MAX_AGE_MS;
    deps.hub.subscribe((streams) => {
      this.#wake(streams);
    });
  }

  /** Streams open on this instance. */
  get openStreams(): number {
    let open = 0;
    for (const count of this.#openByUser.values()) open += count;
    return open;
  }

  /**
   * A single-use ticket for the actor to open one stream within `TICKET_TTL_MS`: `EventSource`
   * cannot send the session token, so the stream's URL carries this instead. Only its hash is kept.
   *
   * @throws Forbidden `agent_not_allowed`: streams are for the web app
   */
  async issueTicket(actor: Actor): Promise<IssuedTicket> {
    assertWebActor(actor);
    const { tickets, clock } = this.#deps;
    const { token, hash } = newSecretToken();
    const createdAt = clock.now();
    const expiresAt = new Date(createdAt.getTime() + TICKET_TTL_MS);
    await tickets.insert({ hash, userId: actor.userId, createdAt, expiresAt });
    return { ticket: token, expiresAt };
  }

  /**
   * Redeems the ticket and opens a stream for its user, resuming after `lastEventId` when given.
   * A ticket is used up even when opening then fails, so every attempt asks for a new one.
   *
   * @throws Validation `invalid_last_event_id`, before the ticket is used
   * @throws Unauthenticated `ticket_invalid`
   * @throws RateLimited `too_many_streams` past `MAX_STREAMS_PER_USER` on this instance
   * @throws NotFound `project_not_found` for a project the user is not in
   */
  async open(
    ticket: string,
    target: StreamTarget,
    lastEventId?: string | null,
  ): Promise<RealtimeStream> {
    const { tickets, outbox, authz, clock } = this.#deps;
    const requested = parseStreamPosition(lastEventId);
    const userId = await tickets.redeem(hashSecretToken(ticket), clock.now());
    if (userId === null) throw ticketInvalid();
    if ((this.#openByUser.get(userId) ?? 0) >= MAX_STREAMS_PER_USER) throw tooManyStreams();

    let viewer: Viewer = { userId, membership: null };
    let stream = userStream(userId);
    if (target.kind === 'project') {
      const actor: Actor = { userId, via: 'web' };
      const { membership } = await authz.require(actor, target.projectId, 'project.read');
      viewer = { userId, membership: membership.role };
      stream = projectStream(target.projectId);
    }
    const head = await outbox.streamHead(stream);
    const firstAfter =
      requested === null || requested >= head
        ? null
        : ((await outbox.readStream(stream, requested, 1))[0]?.sequence ?? null);
    const start = streamStart(requested, head, firstAfter);
    const projectId = target.kind === 'project' ? target.projectId : null;
    const follower = new Follower(stream, projectId, viewer, start.position);
    return {
      stream,
      userId,
      start,
      messages: (signal) => this.#follow(follower, start, signal),
    };
  }

  /**
   * Ends every stream on this instance as `shutdown`, and any opened from now on right after it is
   * ready, so the server can stop. It does not wait for them.
   */
  endAll(): void {
    this.#closing = true;
    for (const followers of this.#followers.values()) {
      for (const follower of followers) follower.wake();
    }
  }

  async *#follow(
    follower: Follower,
    start: StreamStart,
    signal: AbortSignal,
  ): AsyncGenerator<StreamMessage, void, undefined> {
    // Woken from here on, before the first read: anything numbered since opening is read below.
    this.#register(follower);
    const closed = (reason: StreamEndReason): StreamMessage => ({
      kind: 'closed',
      position: follower.position,
      reason,
    });
    try {
      const startedAt = performance.now();
      const endsAt = startedAt + this.#maxAgeMs;
      let heartbeatAt = startedAt + this.#heartbeatMs;
      yield {
        kind: 'ready',
        stream: follower.stream,
        position: start.position,
        reset: start.reset,
        heartbeatMs: this.#heartbeatMs,
      };
      for (;;) {
        if (signal.aborted) return;
        if (this.#closing) {
          yield closed('shutdown');
          return;
        }
        follower.takeWake();
        if (!(yield* this.#catchUp(follower, signal))) {
          yield closed('access_ended');
          return;
        }
        if (signal.aborted) return;
        const now = performance.now();
        if (now >= endsAt) {
          yield closed('expired');
          return;
        }
        if (now >= heartbeatAt) {
          if (follower.projectId !== null) {
            follower.viewer = await this.#viewerOf(follower.userId, follower.projectId);
            if (follower.viewer.membership === null) {
              yield closed('access_ended');
              return;
            }
          }
          yield { kind: 'heartbeat', position: follower.position };
          heartbeatAt = performance.now() + this.#heartbeatMs;
        }
        await follower.sleep(Math.min(heartbeatAt, endsAt) - performance.now(), signal);
      }
    } finally {
      this.#unregister(follower);
    }
  }

  /**
   * Hands on what the viewer may see after the follower's position, page by page. Returns false
   * once the viewer of a project stream is no longer in it: their own `member.left` (or
   * `project.deleted`) is the last event they get.
   */
  async *#catchUp(
    follower: Follower,
    signal: AbortSignal,
  ): AsyncGenerator<StreamMessage, boolean, undefined> {
    const { outbox } = this.#deps;
    for (;;) {
      const entries = await outbox.readStream(follower.stream, follower.position, PAGE_SIZE);
      for (const { sequence, event } of entries) {
        if (signal.aborted) return true;
        const { projectId } = follower;
        if (projectId !== null && MEMBERSHIP_EVENT_TYPES.has(event.type)) {
          follower.viewer = await this.#viewerOf(follower.userId, projectId);
        }
        if (canSee(event, follower.viewer)) yield { kind: 'event', sequence, event };
        follower.position = sequence;
        if (projectId !== null && follower.viewer.membership === null) return false;
      }
      if (entries.length < PAGE_SIZE) return true;
    }
  }

  async #viewerOf(userId: string, projectId: string): Promise<Viewer> {
    const membership = await this.#deps.memberships.get(projectId, userId);
    return { userId, membership: membership?.role ?? null };
  }

  #wake(streams: readonly string[]): void {
    for (const stream of streams) {
      for (const follower of this.#followers.get(stream) ?? []) follower.wake();
    }
  }

  #register(follower: Follower): void {
    const followers = this.#followers.get(follower.stream) ?? new Set<Follower>();
    followers.add(follower);
    this.#followers.set(follower.stream, followers);
    this.#openByUser.set(follower.userId, (this.#openByUser.get(follower.userId) ?? 0) + 1);
    this.#deps.logger.debug({ stream: follower.stream }, 'realtime stream opened');
  }

  #unregister(follower: Follower): void {
    const followers = this.#followers.get(follower.stream);
    followers?.delete(follower);
    if (followers?.size === 0) this.#followers.delete(follower.stream);
    const open = (this.#openByUser.get(follower.userId) ?? 1) - 1;
    if (open > 0) this.#openByUser.set(follower.userId, open);
    else this.#openByUser.delete(follower.userId);
    this.#deps.logger.debug(
      { stream: follower.stream, position: follower.position },
      'realtime stream ended',
    );
  }
}
