import type { ProjectStatus, Role } from './projects.js';
import type { ActorChannel } from './users.js';

/**
 * The permission policy (#13): what each role may do in a project. Every project-scoped service
 * call asks `decide` (through `Authz`), so the rules live here and nowhere else. Later features
 * add their actions to `POLICY`; the policy table tests and the route permission matrix must
 * then say what they expect of them.
 *
 * Joining members (#94) were picked for the project and are agreeing its terms. They read the
 * project (`project.read`: its title, description, pitch video, roles, members and terms), answer
 * and propose terms, and can leave; the work itself (`workspace.read`) and every other action
 * wait until an agreement that names them is in force.
 */

/** Always, never, or only on resources the actor created or is assigned to. */
export type Grant = 'yes' | 'no' | 'own';

/**
 * What an action does to a project, which decides whether a done project still allows it (#17).
 * A done or cancelled (#99) project is read-only: it allows `read`s, and the writes that come
 * after the work is over: money (`ledger`: sales, refunds and payouts, #39, and the offers a done
 * project sells, #38, which `OfferService` refuses a cancelled one), and what only takes
 * things out of reach (`privacy`): privacy requests (#58), closing the project page or changing
 * its link (#90), and taking yourself off the page (#92).
 * Every other `write` is refused with 409 `project_done` or `project_cancelled`. Webhook
 * deliveries are nobody's action in a project, so the policy never stops them.
 */
export type ActionKind = 'read' | 'write' | 'ledger' | 'privacy';

/** The kinds of action a done or cancelled project still allows. */
export const OPEN_WHEN_DONE: ReadonlySet<ActionKind> = new Set<ActionKind>([
  'read',
  'ledger',
  'privacy',
]);

export interface ActionRule {
  readonly owner: Grant;
  readonly member: Grant;
  readonly joining: Grant;
  readonly kind: ActionKind;
}

export const POLICY = {
  'project.read': { owner: 'yes', member: 'yes', joining: 'yes', kind: 'read' },
  // The work (#94): the plan, board, tasks, chat, files, activity, notes and briefs, and who has
  // been invited. Everyone in the project reads it but joining members.
  'workspace.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'project.update': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'project.delete': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'project.activate': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'project.complete': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'project.leave': { owner: 'yes', member: 'yes', joining: 'yes', kind: 'write' },
  // The unlisted project page (#90): owners see its link, and open, close and rotate it. Agents
  // may not: who can find the project is the organizer's call. Closing the page, or rotating its
  // link, only takes it out of reach, so that still works once the project is done.
  'page.read': { owner: 'yes', member: 'no', joining: 'no', kind: 'read' },
  'page.open': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'page.close': { owner: 'yes', member: 'no', joining: 'no', kind: 'privacy' },
  // The pitch and release kit (#52): owners write the template every member's kit starts from.
  // Everyone in the project, joining members too, keeps their own copy of the texts and marks
  // their part posted on release day, by hand or through their own Claude Code: all of a kit is
  // public anyway, and each kit is only ever its person's own.
  'kit.manage': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'kit.edit': { owner: 'yes', member: 'yes', joining: 'yes', kind: 'write' },
  // Open roles (#91): owners write them; members and agents read them with the project.
  'role.manage': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Applications (#93): owners read them, and keep notes on them (#96), by hand or through their
  // own Claude Code; deciding on one is for the web app. Applicants aren't members: they reach
  // their own applications outside the project's rules.
  'application.read': { owner: 'yes', member: 'no', joining: 'no', kind: 'read' },
  'application.note': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'application.decide': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'member.manage': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Whether the project page (#92) shows someone is theirs to choose, and only for themselves.
  // Taking yourself off it only takes you out of reach, so that still works once it is done.
  'member.show': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  'member.hide': { owner: 'yes', member: 'yes', joining: 'yes', kind: 'privacy' },
  'invite.create': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'invite.suggest': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  'terms.propose': { owner: 'yes', member: 'yes', joining: 'yes', kind: 'write' },
  'terms.respond': { owner: 'yes', member: 'yes', joining: 'yes', kind: 'write' },
  // Members withdraw their own proposals; owners may withdraw any.
  'terms.withdraw': { owner: 'yes', member: 'own', joining: 'own', kind: 'write' },
  'task.create': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  // Members change and move the tasks they created or are assigned to; owners any task.
  'task.update': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  // Members delete the tasks they created (checked without assignees); owners any task.
  'task.delete': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  // Lifting the review a task needs is for owners: the review guards what was agreed.
  'task.waive_review': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Deliveries (#33): only a task's assignee hands in its work, owners included (checked against
  // the assignee alone, never the task's creator), by hand or through their own Claude Code. The
  // submitter withdraws it, or an owner does.
  'submission.create': { owner: 'own', member: 'own', joining: 'no', kind: 'write' },
  'submission.withdraw': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  // Owners review deliveries (#34), by hand: approving one earns its share (#40). Whose approval
  // counts, and whether a submitter may approve their own, is the review policy's rule.
  'submission.review': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Checks (#35): the submitter or an owner asks teammates' Claude Code to review a delivery, and
  // any member's Claude Code posts its review, which is advice. Escalating work the rules hold
  // back is its submitter's ask of the owners, made by hand.
  'submission.request_agent_review': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  'submission.agent_review': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  'submission.escalate': { owner: 'own', member: 'own', joining: 'no', kind: 'write' },
  // How deliveries are approved (#34) is for owners, who approve them.
  'review_policy.update': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Task proposals (#29): anyone proposes work; deciding on a proposal is making a task, so it
  // takes `task.create`, which agents never have.
  'task.propose': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  // Notes on tasks (#29): any member adds them, and nobody edits them.
  'note.add': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  // Chat (#21): which channels someone may post in or read is the channel's rule, not the role's.
  'message.post': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  // Only its author rewrites a message, owners included: nobody puts words in another's mouth.
  'message.edit': { owner: 'own', member: 'own', joining: 'no', kind: 'write' },
  // Members delete their own messages; owners moderate the project's channel and task threads.
  'message.delete': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  // Marking chat read (#22) is reading: it moves only the reader's own place, so a done project
  // allows it. Agents may not: what is unread is for the person to see.
  'chat.mark_read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  // Files and links (#24): any member adds them, and removes what they added; owners tidy up
  // anything. Attaching one to a task is changing the task (`task.update`); to a message, posting.
  'asset.add': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  'asset.delete': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  // Briefs (#31): everyone who works in the project reads them (`workspace.read`); owners ask for
  // one beyond the daily brief, within the project's daily quota. Agents may not: a brief may cost
  // Troupe a model call.
  'brief.create': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Money (#39): everyone who works in the project reads what came in and what it holds, but only
  // owners see who paid. Owners compare the ledger with Stripe on demand, still once the project
  // is done, when income can still arrive. Agents read the money page's totals and their person's
  // own numbers (#41), which name no payer.
  'money.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'money.reconcile': { owner: 'yes', member: 'no', joining: 'no', kind: 'ledger' },
  // Backing (#97): everyone who works in the project reads the campaign, its totals and what each
  // member's link brought; owners draft it, launch it, and cancel it before its deadline (#98).
  // Agents read it, and never change it.
  'campaign.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'campaign.edit': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'campaign.launch': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'campaign.cancel': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  // Cancelling a funded project (#99): an owner asks, everyone who works in it decides, by hand
  // in the web app, and only whoever asked withdraws the request.
  'cancel_request.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'cancel_request.create': { owner: 'yes', member: 'no', joining: 'no', kind: 'write' },
  'cancel_request.decide': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  'cancel_request.withdraw': { owner: 'own', member: 'own', joining: 'no', kind: 'write' },
  // Shared costs (#42): everyone who works in the project reads them, and answers them by hand in
  // the web app: counters, approves or declines. Only whoever created a task proposes what its
  // work costs, and only they, or an owner, cancel it before its money is released. Only its
  // buyer shows what they spent of the money released to them (#44), still once the project is
  // done, as a receipt can come after. Anyone who works in it reminds whoever hasn't paid their
  // share (#45).
  'cost.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'cost.propose': { owner: 'own', member: 'own', joining: 'no', kind: 'write' },
  'cost.respond': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  'cost.cancel': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
  'cost.receipt': { owner: 'own', member: 'own', joining: 'no', kind: 'ledger' },
  'cost.remind': { owner: 'yes', member: 'yes', joining: 'no', kind: 'write' },
  // Payouts (#40), once the project is done: everyone who works in it reads them, and approves
  // or declines each statement by hand in the web app; owners propose one when income is held.
  // No agent takes any of them.
  'payout.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'payout.propose': { owner: 'yes', member: 'no', joining: 'no', kind: 'ledger' },
  'payout.respond': { owner: 'yes', member: 'yes', joining: 'no', kind: 'ledger' },
  // Offers (#38): everyone who works in the project reads them; owners write them, put them on
  // sale once the project is done, and take them off the page. Agents read them, and never change
  // one.
  'offer.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'offer.edit': { owner: 'yes', member: 'no', joining: 'no', kind: 'ledger' },
  'offer.activate': { owner: 'yes', member: 'no', joining: 'no', kind: 'ledger' },
  'offer.archive': { owner: 'yes', member: 'no', joining: 'no', kind: 'ledger' },
  // Settle-ups (#100): everyone who works in the project reads every declaration and what shows
  // it. The member a settled-up source lands with declares it, which the service checks against
  // the terms, and pays it in or cancels it, in the web app. Agents read them, and never declare
  // or pay one.
  'settle_up.read': { owner: 'yes', member: 'yes', joining: 'no', kind: 'read' },
  'settle_up.declare': { owner: 'yes', member: 'yes', joining: 'no', kind: 'ledger' },
  'settle_up.pay': { owner: 'own', member: 'own', joining: 'no', kind: 'ledger' },
  'settle_up.cancel': { owner: 'own', member: 'own', joining: 'no', kind: 'ledger' },
} as const satisfies Record<string, ActionRule>;

export type Action = keyof typeof POLICY;
export const ACTIONS = Object.keys(POLICY) as readonly Action[];

/** A rule for every action: `POLICY`, or a variant of it in tests. */
export type Policy = Readonly<Record<Action, ActionRule>>;

/**
 * Whether someone in this role works in the project (#94): reads the plan and the work, and is
 * someone to assign a task to, mention, or count towards starting the project. Owners and members
 * do; joining members don't yet.
 */
export function inWorkspace(role: Role): boolean {
  return POLICY['workspace.read'][role] === 'yes';
}

/**
 * What a creator's own Claude Code may do through an agent token (#26), still within its person's
 * role: read the project and its work, and work on tasks (#28): change and move them, post in
 * their threads and keep output links; propose tasks and add notes (#29), but never make a task or
 * decide on a proposal. An owner's may read the project's applications and keep notes on them
 * (#96), but never decide on one. Anyone's may rewrite their own kit's texts and mark their part
 * posted (#52), but not the template. An assignee's may hand in a task's work (#33), but never
 * withdraw or approve it, and anyone's may post a review of a teammate's delivery when one is
 * asked for (#35), which is advice. Anyone's may read the campaign's totals (#97), but never
 * change or launch it. Anyone's may read the project's shared costs, propose one for a task its
 * person created, and remind whoever hasn't paid their share (#45), but never approve, answer or
 * cancel one, pay a share or show a receipt: a cost an agent proposes waits for its own person's
 * approval too. Anyone's may read the project's money (#41), which moves none, its offers (#38)
 * and its settle-ups (#100), but never write an offer, put it on sale, or declare, pay in or
 * cancel a settle-up. Anything else, such as accepting terms or
 * applicants, approving work, managing members or moving money, needs the creator in the web app.
 */
export const AGENT_ALLOWED_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'project.read',
  'workspace.read',
  'task.update',
  'task.propose',
  'note.add',
  'message.post',
  'asset.add',
  'application.read',
  'application.note',
  'kit.edit',
  'submission.create',
  'submission.agent_review',
  'campaign.read',
  'cost.read',
  'cost.propose',
  'cost.remind',
  'money.read',
  'offer.read',
  'settle_up.read',
]);

/** A resource some actions are granted on only to the people it belongs to. */
export interface OwnedResource {
  readonly createdBy: string;
  readonly assigneeIds?: readonly string[];
}

/** Why an action was refused: the channel (an agent), the role, or a done or cancelled project. */
export type Refusal = 'agent' | 'role' | 'done' | 'cancelled';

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
 * assigned to), then whether a done or cancelled project still allows it.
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
  if (subject.status === 'done' && !OPEN_WHEN_DONE.has(rule.kind)) return refused('done');
  if (subject.status === 'cancelled' && !OPEN_WHEN_DONE.has(rule.kind)) {
    return refused('cancelled');
  }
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
