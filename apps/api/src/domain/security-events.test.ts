import { describe, expect, it } from 'vitest';
import type { Audience, DomainEvent } from './events.js';
import { isSecurityEventType, SECURITY_EVENT_TYPES, securityEventOf } from './security-events.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const PROJECT = '00000000-0000-7000-8000-0000000000f1';
const at = new Date('2027-03-01T15:00:00.000Z');

function event(
  type: string,
  overrides: { audience?: Audience; payload?: Record<string, unknown>; actorId?: string } = {},
): DomainEvent {
  return {
    id: '00000000-0000-7000-8000-0000000000e1',
    type,
    projectId: PROJECT,
    actorId: overrides.actorId ?? ADA,
    via: 'web',
    audience: overrides.audience ?? { kind: 'members' },
    payload: overrides.payload ?? {},
    occurredAt: at,
  };
}

describe('securityEventOf', () => {
  it.each([
    'agent_token.created',
    'agent_token.first_used',
    'agent_token.revoked',
    'payout_account.created',
    'payout_account.updated',
  ])('keeps %s for the one person it is for: the owner of the token or account', (type) => {
    const entry = securityEventOf(
      event(type, {
        actorId: ADA,
        audience: { kind: 'users', userIds: [GRACE] },
        payload: { tokenId: 't' },
      }),
    );
    expect(entry).toEqual({
      id: '00000000-0000-7000-8000-0000000000e1',
      userId: GRACE,
      type,
      projectId: PROJECT,
      actorId: ADA,
      via: 'web',
      details: { tokenId: 't' },
      occurredAt: at,
    });
  });

  it('keeps no token or account event that is not for exactly one person', () => {
    const shared = { audience: { kind: 'users', userIds: [ADA, GRACE] } } as const;
    expect(securityEventOf(event('agent_token.created', shared))).toBeNull();
    expect(
      securityEventOf(event('payout_account.updated', { audience: { kind: 'members' } })),
    ).toBeNull();
  });

  it.each(['payout.member_approved', 'cost.member_approved', 'project.cancel_approved'])(
    'keeps %s for whoever gave the approval, whoever else it was shown to',
    (type) => {
      expect(securityEventOf(event(type, { actorId: GRACE }))?.userId).toBe(GRACE);
    },
  );

  it('keeps a role change for the member whose role it is, not for whoever changed it', () => {
    const changed = event('member.role_changed', {
      actorId: ADA,
      audience: { kind: 'everyone' },
      payload: { membershipId: 'm', userId: GRACE, from: 'member', to: 'owner' },
    });
    expect(securityEventOf(changed)).toMatchObject({
      userId: GRACE,
      actorId: ADA,
      details: { from: 'member', to: 'owner' },
    });
    expect(securityEventOf(event('member.role_changed', { payload: {} }))).toBeNull();
  });

  it('keeps nothing of any other event', () => {
    for (const type of ['task.created', 'payout.proposed', 'credit.created', 'user.deleted']) {
      expect(isSecurityEventType(type)).toBe(false);
      expect(
        securityEventOf(event(type, { audience: { kind: 'users', userIds: [ADA] } })),
      ).toBeNull();
    }
    expect(SECURITY_EVENT_TYPES.every(isSecurityEventType)).toBe(true);
  });
});
