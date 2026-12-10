import { describe, expect, it } from 'vitest';
import { type Agreement, agreementFrom, inForceAt } from './agreements.js';
import { InvalidState } from './errors.js';
import type { TermsProposal } from './terms.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const day = (n: number) => new Date(Date.UTC(2026, 2, n, 9));

function proposal(overrides: Partial<TermsProposal> = {}): TermsProposal {
  return {
    id: 'proposal-1',
    projectId: 'project',
    version: 1,
    parentVersion: null,
    proposedBy: ADA,
    status: 'accepted',
    startDate: '2026-04-01',
    endDate: '2026-04-30',
    notes: 'Two videos, one launch.',
    deliverables: [
      { key: 'film', userId: GRACE, description: 'Edit the film', quantity: 1, dueDate: null },
    ],
    split: [
      { userId: ADA, kind: 'share', bps: 10_000 },
      { userId: GRACE, kind: 'fixed', cents: 50_000 },
    ],
    releaseDate: '2026-05-01',
    currency: 'eur',
    sources: [
      { key: 'backing', label: 'Backing', kind: 'through_troupe', receiverId: null },
      { key: 'upload', label: 'The shared upload', kind: 'settled_up', receiverId: GRACE },
    ],
    costsRepaidFirst: false,
    conceptOwnerId: GRACE,
    leaverRule: 'forfeit',
    acceptances: [
      { userId: ADA, acceptedAt: day(1) },
      { userId: GRACE, acceptedAt: day(2) },
    ],
    createdAt: day(1),
    closedAt: day(2),
    ...overrides,
  };
}

describe('agreementFrom', () => {
  it('freezes accepted terms into version 1, in force from when the last member accepted', () => {
    const accepted = proposal();

    const agreement = agreementFrom(accepted, null, 'agreement-1', day(2));

    expect(agreement).toEqual({
      id: 'agreement-1',
      projectId: 'project',
      version: 1,
      proposalId: 'proposal-1',
      proposalVersion: 1,
      effectiveFrom: day(2),
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      notes: 'Two videos, one launch.',
      deliverables: accepted.deliverables,
      split: accepted.split,
      // The money terms (#95), exactly as proposed.
      releaseDate: '2026-05-01',
      currency: 'eur',
      sources: accepted.sources,
      costsRepaidFirst: false,
      conceptOwnerId: GRACE,
      leaverRule: 'forfeit',
      acceptedBy: accepted.acceptances,
    });
    // A copy: nothing shared with the proposal it came from.
    expect(agreement.split).not.toBe(accepted.split);
    expect(agreement.deliverables[0]).not.toBe(accepted.deliverables[0]);
    expect(agreement.sources[0]).not.toBe(accepted.sources[0]);
  });

  it('makes an amendment the next version, never in force before the previous one', () => {
    const first = agreementFrom(proposal(), null, 'agreement-1', day(5));
    const amendment = proposal({ id: 'proposal-3', version: 3 });

    expect(agreementFrom(amendment, first, 'agreement-2', day(9))).toMatchObject({
      version: 2,
      proposalVersion: 3,
      effectiveFrom: day(9),
    });
    // A clock that reads earlier than version 1's start does not put version 2 before it.
    expect(agreementFrom(amendment, first, 'agreement-2', day(4)).effectiveFrom).toEqual(day(5));
  });

  it('refuses terms that are not accepted', () => {
    let caught: unknown;
    try {
      agreementFrom(proposal({ status: 'open', closedAt: null }), null, 'agreement-1', day(2));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidState);
    expect(caught).toMatchObject({ code: 'proposal_open', details: { version: 1 } });
  });
});

describe('inForceAt', () => {
  const version = (n: number, effectiveFrom: Date) => ({ version: n, effectiveFrom }) as Agreement;
  const v1 = version(1, day(1));
  const v2 = version(2, day(10));
  const v3 = version(3, day(10));

  it('finds the latest version that had taken effect, in any order', () => {
    for (const agreements of [
      [v1, v2, v3],
      [v3, v1, v2],
    ]) {
      expect(inForceAt(agreements, new Date(day(1).getTime() - 1))).toBeNull();
      expect(inForceAt(agreements, day(1))).toBe(v1);
      expect(inForceAt(agreements, day(9))).toBe(v1);
      // Two versions in force from the same moment: the later one.
      expect(inForceAt(agreements, day(10))).toBe(v3);
      expect(inForceAt(agreements, day(30))).toBe(v3);
    }
    expect(inForceAt([], day(30))).toBeNull();
  });
});
