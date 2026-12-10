import type { Agreement } from './agreements.js';
import { Conflict, InvalidState } from './errors.js';
import type { Project, ProjectStatus } from './projects.js';
import { nextVersion } from './versioning.js';

/**
 * The project lifecycle (#17): forming → active → done, never back. An owner activates a forming
 * project once it has an agreement and at least two members, and completes an active one. An
 * active project can instead be cancelled (#99), when it won't ship. A done or cancelled project
 * is read-only: the policy refuses its writes.
 */
export const LIFECYCLE_ACTIONS = ['activate', 'complete', 'cancel'] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];

export const LIFECYCLE: Readonly<
  Record<LifecycleAction, { readonly from: ProjectStatus; readonly to: ProjectStatus }>
> = {
  activate: { from: 'forming', to: 'active' },
  complete: { from: 'active', to: 'done' },
  cancel: { from: 'active', to: 'cancelled' },
};

/** A collab needs at least two creators. */
export const MIN_ACTIVE_MEMBERS = 2;

const WHERE_IT_IS: Readonly<Record<ProjectStatus, string>> = {
  forming: 'The project is still forming: activate it first.',
  active: 'The project is already active.',
  done: 'The project is done and no longer changes.',
  cancelled: 'The project was cancelled and no longer changes.',
};

/**
 * The project after `action` at `at`: its new status, when it got there, and its next version.
 *
 * @throws InvalidState `project_<status>` when the project is not where the action starts from
 */
export function transition(project: Project, action: LifecycleAction, at: Date): Project {
  const { from, to } = LIFECYCLE[action];
  if (project.status !== from) {
    throw new InvalidState(`project_${project.status}`, WHERE_IT_IS[project.status], {
      details: { status: project.status },
    });
  }
  return {
    ...project,
    status: to,
    activatedAt: action === 'activate' ? at : project.activatedAt,
    completedAt: action === 'complete' ? at : project.completedAt,
    cancelledAt: action === 'cancel' ? at : project.cancelledAt,
    updatedAt: at,
    version: nextVersion(project.version),
  };
}

/**
 * Checks that a forming project can start: it needs an agreement and at least two members.
 * Joining members (#94) don't count: they aren't working in it yet.
 *
 * @param members how many owners and members the project has
 * @throws InvalidState `agreement_missing`
 * @throws Conflict `too_few_members`
 */
export function assertReadyToActivate(
  agreement: Agreement | null,
  members: number,
): asserts agreement is Agreement {
  if (agreement === null) {
    throw new InvalidState('agreement_missing', 'Agree on terms before activating the project.');
  }
  if (members < MIN_ACTIVE_MEMBERS) {
    throw new Conflict(
      'too_few_members',
      `A project needs at least ${MIN_ACTIVE_MEMBERS} members to start.`,
      { details: { members, minimum: MIN_ACTIVE_MEMBERS } },
    );
  }
}
