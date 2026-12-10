import type { DomainEvent, EventChannel, EventPayload } from './events.js';

/**
 * A person's security log (#57): what happened to their account's keys, money and data, so they
 * can spot what they didn't do. Each entry is one domain event, kept for the one person it
 * concerns: the owner of an agent token, a payout account or an export of their data (#58),
 * whoever gave an approval that moves money or ends a project, and the member whose role changed.
 */
export const SECURITY_EVENT_TYPES = [
  // Agent tokens (#26): made, first used, revoked.
  'agent_token.created',
  'agent_token.first_used',
  'agent_token.revoked',
  // Payout accounts (#37): made, and every change Stripe reports.
  'payout_account.created',
  'payout_account.updated',
  // Approvals by hand that move money or end a project (#40, #42, #99).
  'payout.member_approved',
  'cost.member_approved',
  'project.cancel_approved',
  // Roles in a project (#13), ownership handed over included.
  'member.role_changed',
  // An export of everything Troupe keeps about them (#58).
  'data_export.requested',
] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

export interface SecurityEvent {
  /** The domain event's id: each is kept once. */
  readonly id: string;
  /** Whose log it is in. */
  readonly userId: string;
  readonly type: SecurityEventType;
  readonly projectId: string | null;
  /** Who did it, and how: in the web app, through Claude Code, or Troupe for them. */
  readonly actorId: string;
  readonly via: EventChannel;
  /** The event's own facts: ids, statuses and numbers, never a secret. */
  readonly details: EventPayload;
  readonly occurredAt: Date;
}

export function isSecurityEventType(type: string): type is SecurityEventType {
  return (SECURITY_EVENT_TYPES as readonly string[]).includes(type);
}

/**
 * The entry an event becomes in its person's security log, or null for an event that isn't one.
 * A token's, a payout account's or an export's event is its owner's, who is its only audience; an
 * approval is the approver's; a role change is the member's whose role it is.
 */
export function securityEventOf(event: DomainEvent): SecurityEvent | null {
  if (!isSecurityEventType(event.type)) return null;
  const userId = personOf(event, event.type);
  if (userId === null) return null;
  return {
    id: event.id,
    userId,
    type: event.type,
    projectId: event.projectId,
    actorId: event.actorId,
    via: event.via,
    details: event.payload,
    occurredAt: event.occurredAt,
  };
}

function personOf(event: DomainEvent, type: SecurityEventType): string | null {
  switch (type) {
    case 'agent_token.created':
    case 'agent_token.first_used':
    case 'agent_token.revoked':
    case 'payout_account.created':
    case 'payout_account.updated':
    case 'data_export.requested': {
      const { audience } = event;
      return audience.kind === 'users' && audience.userIds.length === 1
        ? (audience.userIds[0] ?? null)
        : null;
    }
    case 'payout.member_approved':
    case 'cost.member_approved':
    case 'project.cancel_approved':
      return event.actorId;
    case 'member.role_changed': {
      const { userId } = event.payload;
      return typeof userId === 'string' ? userId : null;
    }
  }
}
