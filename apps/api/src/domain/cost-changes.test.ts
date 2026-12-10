import { describe, expect, it } from 'vitest';
import { COST_RULES, costChange } from './cost-changes.js';
import { COST_LAPSE_REASONS } from './costs.js';

const AT = new Date('2026-12-10T10:00:00.000Z');
const cost = { id: 'cost-1', status: 'approved', version: 2, updatedAt: AT } as const;

describe('costChange', () => {
  it('records who changed a cost by hand, from what to what, at its update', () => {
    expect(
      costChange({
        id: 'change-1',
        before: { status: 'open' },
        after: cost,
        cause: { actor: { userId: 'linus', via: 'web', projectId: 'project-1' } },
        details: { approvals: 3 },
      }),
    ).toEqual({
      id: 'change-1',
      costId: 'cost-1',
      from: 'open',
      to: 'approved',
      version: 2,
      by: { userId: 'linus', via: 'web' },
      rule: null,
      details: { approvals: 3 },
      at: AT,
    });
  });

  it("records the rule that changed it instead, and a new cost's first status", () => {
    expect(
      costChange({
        id: 'change-2',
        before: null,
        after: { ...cost, status: 'open', version: 1 },
        cause: { rule: 'shares_asked' },
      }),
    ).toMatchObject({ from: null, to: 'open', version: 1, by: null, rule: 'shares_asked' });
    expect(
      costChange({ id: 'change-3', before: cost, after: cost, cause: { rule: 'released' } })
        .details,
    ).toEqual({});
  });

  it('names every way Troupe cancels a cost as a rule', () => {
    for (const reason of COST_LAPSE_REASONS) expect(COST_RULES).toContain(reason);
    expect(new Set(COST_RULES).size).toBe(COST_RULES.length);
  });
});
