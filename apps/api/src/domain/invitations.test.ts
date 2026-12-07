import { describe, expect, it } from 'vitest';
import { Gone, InvalidState, Validation } from './errors.js';
import {
  assertTransition,
  canTransition,
  emailHint,
  expiryFrom,
  hasLapsed,
  INVITATION_STATUSES,
  INVITATION_TTL_MS,
  type Invitation,
  type InvitationStatus,
  isOpen,
  parseInvitee,
} from './invitations.js';

const now = new Date('2026-03-01T09:00:00.000Z');

function invitation(overrides: Partial<Invitation> = {}): Invitation {
  return {
    id: '00000000-0000-7000-8000-000000000001',
    projectId: '00000000-0000-7000-8000-000000000002',
    inviteeUserId: null,
    inviteeEmail: 'grace@example.com',
    invitedBy: '00000000-0000-7000-8000-000000000003',
    approvedBy: '00000000-0000-7000-8000-000000000003',
    status: 'pending',
    tokenHash: null,
    expiresAt: expiryFrom(now),
    createdAt: now,
    updatedAt: now,
    respondedAt: null,
    ...overrides,
  };
}

function caught(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('expected it to throw');
}

describe('invitees', () => {
  it('reads a handle or an address, normalized', () => {
    expect(parseInvitee({ handle: '@Grace_Hopper' })).toEqual({
      kind: 'handle',
      handle: 'grace_hopper',
    });
    expect(parseInvitee({ email: '  Grace@Example.COM ' })).toEqual({
      kind: 'email',
      email: 'grace@example.com',
    });
  });

  it.each([
    [{}, 'handle', 'invitee_missing'],
    [{ handle: 'grace', email: 'grace@example.com' }, 'handle', 'invitee_missing'],
    [{ handle: 'no spaces allowed' }, 'handle', 'handle_invalid'],
    [{ email: 'not-an-address' }, 'email', 'email_invalid'],
    [{ email: 'grace@localhost' }, 'email', 'email_invalid'],
    [{ email: `${'a'.repeat(250)}@example.com` }, 'email', 'email_invalid'],
  ])('refuses %j', (input, path, code) => {
    const error = caught(() => parseInvitee(input));
    expect(error).toBeInstanceOf(Validation);
    expect(error).toMatchObject({ code: 'invitation_invalid', fieldErrors: [{ path, code }] });
  });
});

describe('invitation states', () => {
  it('is open while suggested or pending', () => {
    expect(INVITATION_STATUSES.filter(isOpen)).toEqual(['suggested', 'pending']);
  });

  it('moves a suggestion to sent, and a sent invitation to an answer, never back', () => {
    const allowed = INVITATION_STATUSES.flatMap((from) =>
      INVITATION_STATUSES.filter((to) => canTransition(from, to)).map((to) => `${from}→${to}`),
    );
    expect(allowed).toEqual([
      'suggested→pending',
      'suggested→revoked',
      'suggested→expired',
      'pending→accepted',
      'pending→declined',
      'pending→revoked',
      'pending→expired',
    ]);
  });

  it('lapses at its expiry, two weeks after it was sent', () => {
    expect(expiryFrom(now).getTime() - now.getTime()).toBe(INVITATION_TTL_MS);
    expect(INVITATION_TTL_MS).toBe(14 * 24 * 60 * 60_000);
    const open = invitation();
    expect(hasLapsed(open, new Date(open.expiresAt.getTime() - 1))).toBe(false);
    expect(hasLapsed(open, open.expiresAt)).toBe(true);
    // Only an open invitation lapses; an answered one stays as it was answered.
    expect(hasLapsed(invitation({ status: 'accepted' }), open.expiresAt)).toBe(false);
  });

  it('allows an answer to a sent invitation that is still open', () => {
    expect(() => {
      assertTransition(invitation(), 'accepted', now);
    }).not.toThrow();
  });

  it('calls an expired invitation gone, whether or not the sweep has marked it yet', () => {
    const lapsed = caught(() => {
      assertTransition(invitation(), 'accepted', invitation().expiresAt);
    });
    expect(lapsed).toBeInstanceOf(Gone);
    expect(lapsed).toMatchObject({ code: 'invitation_expired' });
    expect(
      caught(() => {
        assertTransition(invitation({ status: 'expired' }), 'accepted', now);
      }),
    ).toBeInstanceOf(Gone);
  });

  it.each<[InvitationStatus, InvitationStatus]>([
    ['suggested', 'accepted'],
    ['accepted', 'declined'],
    ['declined', 'accepted'],
    ['revoked', 'accepted'],
    ['pending', 'pending'],
  ])('refuses %s → %s, naming where it stands', (from, to) => {
    const error = caught(() => {
      assertTransition(invitation({ status: from }), to, now);
    });
    expect(error).toBeInstanceOf(InvalidState);
    expect(error).toMatchObject({ code: `invitation_${from}`, details: { status: from } });
  });
});

describe('email hints', () => {
  it('shows the first letter and the domain only', () => {
    expect(emailHint('grace@example.com')).toBe('g…@example.com');
    expect(emailHint('g@example.com')).toBe('g…@example.com');
  });
});
