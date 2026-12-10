import { describe, expect, it } from 'vitest';
import type { Agreement } from './agreements.js';
import { Conflict, InvalidState } from './errors.js';
import {
  assertReadyToActivate,
  LIFECYCLE_ACTIONS,
  type LifecycleAction,
  MIN_ACTIVE_MEMBERS,
  transition,
} from './lifecycle.js';
import { type Project, PROJECT_STATUSES, type ProjectStatus } from './projects.js';

const created = new Date('2026-03-01T09:00:00.000Z');
const at = new Date('2026-03-05T09:00:00.000Z');

function project(status: ProjectStatus): Project {
  return {
    id: 'project',
    title: 'Spring launch',
    description: null,
    pitchVideoUrl: null,
    plan: null,
    pageStatus: 'draft',
    pageToken: null,
    pageOpenedAt: null,
    pageClosedAt: null,
    timezone: 'Europe/London',
    status,
    activatedAt: status === 'forming' ? null : created,
    completedAt: status === 'done' ? created : null,
    cancelledAt: status === 'cancelled' ? created : null,
    createdBy: 'ada',
    createdAt: created,
    updatedAt: created,
    version: 3,
  };
}

/** Every status × action: where the project ends up, or the code it is refused with. */
const TABLE: readonly [ProjectStatus, LifecycleAction, ProjectStatus | `project_${string}`][] = [
  ['forming', 'activate', 'active'],
  ['forming', 'complete', 'project_forming'],
  ['active', 'activate', 'project_active'],
  ['active', 'complete', 'done'],
  ['done', 'activate', 'project_done'],
  ['done', 'complete', 'project_done'],
  // Cancelling a funded project (#99): only an active one, and nothing after.
  ['forming', 'cancel', 'project_forming'],
  ['active', 'cancel', 'cancelled'],
  ['done', 'cancel', 'project_done'],
  ['cancelled', 'activate', 'project_cancelled'],
  ['cancelled', 'complete', 'project_cancelled'],
  ['cancelled', 'cancel', 'project_cancelled'],
];

describe('the project lifecycle', () => {
  it('has a row for every status and action', () => {
    expect(TABLE).toHaveLength(PROJECT_STATUSES.length * LIFECYCLE_ACTIONS.length);
  });

  it.each(TABLE)('takes a %s project to %s → %s', (status, action, outcome) => {
    const before = project(status);
    if (outcome.startsWith('project_')) {
      let caught: unknown;
      try {
        transition(before, action, at);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InvalidState);
      expect(caught).toMatchObject({ code: outcome, details: { status } });
      return;
    }
    const after = transition(before, action, at);
    expect(after.status).toBe(outcome);
    expect(after).toMatchObject({ updatedAt: at, version: 4 });
  });

  it('records when the project became active, and when it was completed', () => {
    const active = transition(project('forming'), 'activate', at);
    expect(active).toMatchObject({ activatedAt: at, completedAt: null });

    const later = new Date('2026-04-30T18:00:00.000Z');
    expect(transition(active, 'complete', later)).toMatchObject({
      status: 'done',
      activatedAt: at,
      completedAt: later,
      cancelledAt: null,
    });
  });

  it('records when the project was cancelled, and keeps when it became active (#99)', () => {
    const later = new Date('2026-04-30T18:00:00.000Z');
    expect(transition(project('active'), 'cancel', later)).toMatchObject({
      status: 'cancelled',
      activatedAt: project('active').activatedAt,
      completedAt: null,
      cancelledAt: later,
    });
  });
});

describe('assertReadyToActivate', () => {
  const agreement = { version: 1 } as Agreement;

  it('needs an agreement', () => {
    let caught: unknown;
    try {
      assertReadyToActivate(null, 3);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidState);
    expect(caught).toMatchObject({ code: 'agreement_missing' });
  });

  it(`needs at least ${MIN_ACTIVE_MEMBERS} members`, () => {
    let caught: unknown;
    try {
      assertReadyToActivate(agreement, 1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Conflict);
    expect(caught).toMatchObject({
      code: 'too_few_members',
      details: { members: 1, minimum: MIN_ACTIVE_MEMBERS },
    });
    expect(() => {
      assertReadyToActivate(agreement, MIN_ACTIVE_MEMBERS);
    }).not.toThrow();
  });
});
