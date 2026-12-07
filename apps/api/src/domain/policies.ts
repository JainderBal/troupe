import type { ProjectStatus, Role } from './projects.js';
import type { ActorChannel } from './users.js';

/**
 * The permission policy (#13): what each role may do in a project. Every project-scoped service
 * call asks `decide` (through `Authz`), so the rules live here and nowhere else. Later features
 * add their actions to `POLICY`; the policy table tests and the route permission matrix must
 * then say what they expect of them.
 */

/** Always, never, or only on resources the actor created or is assigned to. */
export type Grant = 'yes' | 'no' | 'own';

export interface ActionRule {
  readonly owner: Grant;
  readonly member: Grant;
  /** Refused once the project is done: a done project is read-only (#17). */
  readonly frozenWhenDone: boolean;
}

export const POLICY = {
  'project.read': { owner: 'yes', member: 'yes', frozenWhenDone: false },
  'project.update': { owner: 'yes', member: 'no', frozenWhenDone: true },
  'project.delete': { owner: 'yes', member: 'no', frozenWhenDone: true },
  'project.activate': { owner: 'yes', member: 'no', frozenWhenDone: true },
  'project.complete': { owner: 'yes', member: 'no', frozenWhenDone: true },
  'project.leave': { owner: 'yes', member: 'yes', frozenWhenDone: true },
  'member.manage': { owner: 'yes', member: 'no', frozenWhenDone: true },
  'invite.create': { owner: 'yes', member: 'no', frozenWhenDone: true },
  'invite.suggest': { owner: 'yes', member: 'yes', frozenWhenDone: true },
  'terms.propose': { owner: 'yes', member: 'yes', frozenWhenDone: true },
  'terms.respond': { owner: 'yes', member: 'yes', frozenWhenDone: true },
  // Members withdraw their own proposals; owners may withdraw any.
  'terms.withdraw': { owner: 'yes', member: 'own', frozenWhenDone: true },
} as const satisfies Record<string, ActionRule>;

export type Action = keyof typeof POLICY;
export const ACTIONS = Object.keys(POLICY) as readonly Action[];

/** A rule for every action: `POLICY`, or a variant of it in tests. */
export type Policy = Readonly<Record<Action, ActionRule>>;

/**
 * What a creator's own Claude Code may do through an agent token (#26). Anything else, such as
 * accepting terms, approving work, managing members or touching money, needs the creator in the
 * web app.
 */
export const AGENT_ALLOWED_ACTIONS: ReadonlySet<Action> = new Set<Action>(['project.read']);

/** A resource some actions are granted on only to the people it belongs to. */
export interface OwnedResource {
  readonly createdBy: string;
  readonly assigneeIds?: readonly string[];
}

/** Why an action was refused: the channel (an agent), the role, or a done project. */
export type Refusal = 'agent' | 'role' | 'done';

export type Decision =
  { readonly allowed: true } | { readonly allowed: false; readonly refusal: Refusal };

export interface PolicySubject {
  readonly actorId: string;
  readonly via: ActorChannel;
  readonly role: Role;
  readonly status: ProjectStatus;
}

const ALLOWED: Decision = { allowed: true };

function refused(refusal: Refusal): Decision {
  return { allowed: false, refusal };
}

function owns(actorId: string, resource: OwnedResource | undefined): boolean {
  if (resource === undefined) return false;
  return resource.createdBy === actorId || (resource.assigneeIds ?? []).includes(actorId);
}

/**
 * Whether the subject may take the action, checked in this order: agents only within their
 * allowlist, then the role's grant (an `own` grant needs a resource the actor created or is
 * assigned to), then whether a done project still allows it.
 */
export function decide(
  action: Action,
  subject: PolicySubject,
  resource?: OwnedResource,
  policy: Policy = POLICY,
): Decision {
  if (subject.via !== 'web' && !AGENT_ALLOWED_ACTIONS.has(action)) return refused('agent');
  const rule = policy[action];
  const grant = rule[subject.role];
  if (grant === 'no' || (grant === 'own' && !owns(subject.actorId, resource))) {
    return refused('role');
  }
  if (rule.frozenWhenDone && subject.status === 'done') return refused('done');
  return ALLOWED;
}

/** What the subject may do in the project, for the web app to show or hide controls. */
export interface Permissions {
  /** Allowed on the project as a whole. */
  readonly actions: readonly Action[];
  /** Allowed only on resources the actor created or is assigned to. */
  readonly ownActions: readonly Action[];
}

export function permissionsOf(subject: PolicySubject, policy: Policy = POLICY): Permissions {
  const ownResource: OwnedResource = { createdBy: subject.actorId };
  const actions = ACTIONS.filter((action) => decide(action, subject, undefined, policy).allowed);
  const ownActions = ACTIONS.filter(
    (action) => !actions.includes(action) && decide(action, subject, ownResource, policy).allowed,
  );
  return { actions, ownActions };
}
