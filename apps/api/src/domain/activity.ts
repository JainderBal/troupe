import type { Audience, DomainEvent, EventChannel, EventPayload } from './events.js';
import { isUuid } from './ids.js';

/** What an activity is about, so the app can link to it. */
export interface ObjectRef {
  /**
   * `project`, `membership`, `invitation`, `proposal` (of terms), `agreement`, `task`, `asset` or
   * `task_proposal`, and more as Troupe grows.
   */
  readonly kind: string;
  readonly id: string;
}

/**
 * One entry of a project's activity feed (#18): an event, kept for the people it was for. It
 * takes the event's id, so an event delivered twice is still one entry.
 */
export interface Activity {
  readonly id: string;
  readonly projectId: string;
  readonly type: string;
  readonly actorId: string;
  readonly via: EventChannel;
  readonly object: ObjectRef | null;
  /** The event's payload: the ids and small facts the app words the entry with. */
  readonly data: EventPayload;
  /** The event's audience. Nobody outside it ever sees the entry. */
  readonly audience: Audience;
  readonly createdAt: Date;
}

/** What a feed is narrowed to. */
export interface ActivityFilters {
  /** A whole type (`terms.proposed`), or a subject (`terms`) for every type of it. */
  readonly type: string | null;
  readonly actorId: string | null;
}

/** The shape of a type filter: a subject, or a whole type. */
export const TYPE_FILTER = /^[a-z][a-z_]*(?:\.[a-z][a-z_]*)*$/;

/** Whether an entry of type `type` passes the type filter `filter`. */
export function matchesType(type: string, filter: string): boolean {
  return type === filter || type.startsWith(`${filter}.`);
}

/**
 * Subjects whose events are about an object of another name: `terms.proposed` is a proposal's,
 * `checklist.item_checked` is about the task whose checklist it is (#20), `note.added` about the
 * task the note is on (#29), `applicant_note.added` about the application (#96), and
 * `release.posted` about the member whose part it is (#52).
 */
const OBJECT_KINDS: Readonly<Record<string, string>> = {
  member: 'membership',
  terms: 'proposal',
  checklist: 'task',
  note: 'task',
  applicant_note: 'application',
  release: 'membership',
};

/** The payload key holding the id of an object of this kind: `ops_task` → `opsTaskId`. */
function idKey(kind: string): string {
  return `${kind.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}Id`;
}

/**
 * What an event is about: its project, for `project.*` events; otherwise the object of its
 * subject whose id the payload holds (`invitationId` for `invitation.*`). Null when it holds none.
 */
export function objectOf(
  event: Pick<DomainEvent, 'type' | 'projectId' | 'payload'>,
): ObjectRef | null {
  const subject = event.type.slice(0, event.type.indexOf('.'));
  if (subject === 'project') {
    return event.projectId === null ? null : { kind: 'project', id: event.projectId };
  }
  const kind = OBJECT_KINDS[subject] ?? subject;
  const id = event.payload[idKey(kind)];
  return typeof id === 'string' && isUuid(id) ? { kind, id } : null;
}

/**
 * Events the feed leaves out. Some change nothing worth reading about later: a task put elsewhere
 * in its own column (#19), a checklist item elsewhere in its checklist (#20), a role elsewhere in
 * the project's list (#91). Chat messages (#21)
 * are read in their channel, so the feed does not repeat them. Release day's reminder (#52) and
 * the reminder to set up a payout account (#37) are for their people's notifications, and so are
 * the asks and daily reminders to pay a share of a cost (#43): the feed lists the cost asking for
 * its shares, and each share paid. So is the reminder that a transfer still waits for its
 * member's payout account (#40): the feed listed it as held. So is a receiver's monthly reminder
 * to declare a settled-up source (#100). Pledges
 * (#97) come and go too often to list one by one: the campaign shows what they add up to. They
 * all still reach the outbox, for anything that keeps a board or a conversation current, or tells
 * someone.
 */
export const UNLISTED_TYPES: ReadonlySet<string> = new Set([
  'task.reordered',
  'checklist.item_moved',
  'role.reordered',
  'message.posted',
  'message.edited',
  'message.deleted',
  'release.reminded',
  'payout_account.needed',
  'pledge.activated',
  'pledge.cancelled',
  'contribution.requested',
  'contribution.reminded',
  'transfer.still_held',
  'settle_up.reminded',
]);

/**
 * The entry an event becomes in its project's feed. Null for an event outside any project, or
 * one of the unlisted types.
 */
export function activityFrom(event: DomainEvent): Activity | null {
  if (event.projectId === null || UNLISTED_TYPES.has(event.type)) return null;
  return {
    id: event.id,
    projectId: event.projectId,
    type: event.type,
    actorId: event.actorId,
    via: event.via,
    object: objectOf(event),
    data: event.payload,
    audience: event.audience,
    createdAt: event.occurredAt,
  };
}
