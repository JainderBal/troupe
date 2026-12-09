import { inWorkspace } from './policies.js';
import type { Role } from './projects.js';
import { ACTOR_CHANNELS } from './users.js';

/**
 * How a change was made: in the web app, by a member's own Claude Code (#27), or by Troupe itself
 * (a job, or a webhook it was sent).
 */
export const EVENT_CHANNELS = [...ACTOR_CHANNELS, 'system'] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];

/** Who caused an event, and how. A request's `Actor` is one; Troupe acting alone is another. */
export interface EventActor {
  readonly userId: string;
  readonly via: EventChannel;
}

/**
 * Troupe acting on its own on behalf of `userId`: the inviter of an invitation that expired, the
 * owner of an account that was deleted.
 */
export function systemActor(userId: string): EventActor {
  return { userId, via: 'system' };
}

/**
 * Who may see an event. Every consumer filters by it: private lane messages and member-only data
 * never reach anyone else.
 */
export type Audience =
  /**
   * Everyone in the event's project, joining members (#94) included: for what they all read, the
   * project itself, its roles, members and terms.
   */
  | { readonly kind: 'everyone' }
  /**
   * The members who work in the event's project, owners included: for the work, which joining
   * members (#94) don't see yet. An event of the work never says `everyone`.
   */
  | { readonly kind: 'members' }
  /** The project's owners only. */
  | { readonly kind: 'owners' }
  /** Exactly these people, for example a member alone, in their own lane (#21). */
  | { readonly kind: 'users'; readonly userIds: readonly string[] };

/** Ids and small facts, never secrets or whole records. Stored as JSON. */
export type EventPayload = Readonly<Record<string, unknown>>;

/** Something that happened, recorded in the same unit of work as the change it describes. */
export interface DomainEvent {
  readonly id: string;
  /** `<subject>.<past-tense verb>`, for example `task.created` or `terms.accepted`. */
  readonly type: string;
  /** The project it happened in, or null outside any project (an invitation, a payout account). */
  readonly projectId: string | null;
  /** The user who caused it. */
  readonly actorId: string;
  /** How they did: in the web app, through their Claude Code, or Troupe did it for them. */
  readonly via: EventChannel;
  readonly audience: Audience;
  readonly payload: EventPayload;
  readonly occurredAt: Date;
}

/** An event's number in one of its streams. */
export interface StreamPosition {
  readonly stream: string;
  readonly sequence: number;
}

/** An event with its number in each of its streams, as consumers receive it. */
export interface NumberedEvent extends DomainEvent {
  /** Empty until the relay has numbered the event. */
  readonly positions: readonly StreamPosition[];
}

/** The person an event is about to be shown to, and their place in the event's project. */
export interface Viewer {
  readonly userId: string;
  /** Null when the viewer is not in the event's project (or it has none). */
  readonly membership: Role | null;
}

const EVENT_TYPE = /^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/;

/** An event that breaks the rules below: a programming error, never the caller's input. */
export class InvalidEvent extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidEvent';
  }
}

/**
 * Checks an event before it is recorded, and removes repeated user ids from its audience.
 *
 * @throws InvalidEvent when the type is malformed, a project audience has no project, or a user
 *   audience names nobody.
 */
export function createEvent(event: DomainEvent): DomainEvent {
  if (!EVENT_TYPE.test(event.type)) {
    throw new InvalidEvent(`Event type "${event.type}" must look like "task.created".`);
  }
  const { audience } = event;
  if (audience.kind !== 'users') {
    if (event.projectId === null) {
      throw new InvalidEvent(
        `Event ${event.type} is for project ${audience.kind} but has no project.`,
      );
    }
    return event;
  }
  const userIds = [...new Set(audience.userIds)];
  if (userIds.length === 0) {
    throw new InvalidEvent(`Event ${event.type} is for specific users but names none.`);
  }
  return { ...event, audience: { kind: 'users', userIds } };
}

/** Whether `viewer` may see an event with this audience. */
export function canSee(event: Pick<DomainEvent, 'audience'>, viewer: Viewer): boolean {
  switch (event.audience.kind) {
    case 'everyone':
      return viewer.membership !== null;
    case 'members':
      return viewer.membership !== null && inWorkspace(viewer.membership);
    case 'owners':
      return viewer.membership === 'owner';
    case 'users':
      return event.audience.userIds.includes(viewer.userId);
  }
}

export function projectStream(projectId: string): string {
  return `project:${projectId}`;
}

export function userStream(userId: string): string {
  return `user:${userId}`;
}

/**
 * The streams an event is numbered in: its project's stream (if it has a project) and the stream
 * of each user it is addressed to. Readers of a stream still filter with `canSee`.
 */
export function streamsOf(event: Pick<DomainEvent, 'projectId' | 'audience'>): string[] {
  const streams = event.projectId === null ? [] : [projectStream(event.projectId)];
  if (event.audience.kind === 'users') {
    for (const userId of new Set(event.audience.userIds)) streams.push(userStream(userId));
  }
  return streams;
}
