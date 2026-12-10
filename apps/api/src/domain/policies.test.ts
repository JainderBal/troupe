import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  type Action,
  AGENT_ALLOWED_ACTIONS,
  decide,
  type Decision,
  inWorkspace,
  OPEN_WHEN_DONE as OPEN_WHEN_DONE_KINDS,
  permissionsOf,
  POLICY,
  type Policy,
  type PolicySubject,
} from './policies.js';
import { PROJECT_STATUSES, type Role, ROLES } from './projects.js';

const ALLOWED: Decision = { allowed: true };
const ROLE: Decision = { allowed: false, refusal: 'role' };
const DONE: Decision = { allowed: false, refusal: 'done' };
const CANCELLED: Decision = { allowed: false, refusal: 'cancelled' };
const AGENT: Decision = { allowed: false, refusal: 'agent' };

function subject(overrides: Partial<PolicySubject> = {}): PolicySubject {
  return { actorId: 'ada', via: 'web', role: 'owner', status: 'forming', ...overrides };
}

/**
 * The policy written out by hand: for each action, what an owner, a member and a joining member
 * (#94) get in the web app in a forming project. A change to `POLICY` must change this table too.
 */
const EXPECTED: Record<Action, Record<Role, Decision>> = {
  'project.read': { owner: ALLOWED, member: ALLOWED, joining: ALLOWED },
  // The work: everyone but joining members, until an agreement names them.
  'workspace.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'project.update': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'project.delete': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'project.activate': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'project.complete': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'project.leave': { owner: ALLOWED, member: ALLOWED, joining: ALLOWED },
  'page.read': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'page.open': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'page.close': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'kit.manage': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Everyone keeps their own kit, joining members too: all of it is public (#52).
  'kit.edit': { owner: ALLOWED, member: ALLOWED, joining: ALLOWED },
  'role.manage': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'application.read': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'application.note': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'application.decide': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'member.manage': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'member.show': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'member.hide': { owner: ALLOWED, member: ALLOWED, joining: ALLOWED },
  'invite.create': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'invite.suggest': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'terms.propose': { owner: ALLOWED, member: ALLOWED, joining: ALLOWED },
  'terms.respond': { owner: ALLOWED, member: ALLOWED, joining: ALLOWED },
  // `own`: a member's or joining member's own proposals only, so not without one.
  'terms.withdraw': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'task.create': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  // `own`: tasks the member created or is assigned to.
  'task.update': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // `own`: tasks the member created.
  'task.delete': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'task.waive_review': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // `own` for everyone: only a task's assignee hands in its work (#33).
  'submission.create': { owner: ROLE, member: ROLE, joining: ROLE },
  // `own`: a member's own submissions.
  'submission.withdraw': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Owners approve the work, or ask for changes (#34); never the submitter, as the service checks.
  'submission.review': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // `own`: a member asks for reviews of their own submissions (#35).
  'submission.request_agent_review': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Any member's Claude Code reviews a teammate's work, as advice; never its own person's.
  'submission.agent_review': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  // `own` for everyone: only a submission's submitter escalates it.
  'submission.escalate': { owner: ROLE, member: ROLE, joining: ROLE },
  'review_policy.update': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'task.propose': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'note.add': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'message.post': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  // `own` for everyone: only a message's author edits it.
  'message.edit': { owner: ROLE, member: ROLE, joining: ROLE },
  // `own`: a member's own messages.
  'message.delete': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'chat.mark_read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'asset.add': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  // `own`: files and links the member added.
  'asset.delete': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'brief.create': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Money (#39): what came in is for everyone who works in the project; reconciling, for owners.
  'money.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'money.reconcile': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Backing (#97, #98): everyone who works in the project reads the campaign; owners draft it,
  // launch it and cancel it.
  'campaign.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'campaign.edit': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'campaign.launch': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'campaign.cancel': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Cancelling a funded project (#99): owners ask, everyone who works in it decides, and only
  // whoever asked withdraws.
  'cancel_request.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'cancel_request.create': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'cancel_request.decide': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'cancel_request.withdraw': { owner: ROLE, member: ROLE, joining: ROLE },
  // Shared costs (#42): everyone who works in the project reads and answers them; only a task's
  // creator proposes what its work costs, and only they, or an owner, cancel a cost. Only its
  // buyer shows a receipt (#44). Everyone reminds whoever hasn't paid (#45).
  'cost.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'cost.propose': { owner: ROLE, member: ROLE, joining: ROLE },
  'cost.respond': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'cost.cancel': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'cost.receipt': { owner: ROLE, member: ROLE, joining: ROLE },
  'cost.remind': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  // Payouts (#40): everyone who works in the project reads them and approves or declines each by
  // hand; only owners propose one.
  'payout.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'payout.propose': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'payout.respond': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  // Offers (#38): everyone who works in the project reads them; owners write them, put them on
  // sale and take them off.
  'offer.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'offer.edit': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'offer.activate': { owner: ALLOWED, member: ROLE, joining: ROLE },
  'offer.archive': { owner: ALLOWED, member: ROLE, joining: ROLE },
  // Settle-ups (#100): everyone who works in the project reads them and may declare one, which the
  // service allows only a source's receiver; only its declarer pays it in or cancels it.
  'settle_up.read': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'settle_up.declare': { owner: ALLOWED, member: ALLOWED, joining: ROLE },
  'settle_up.pay': { owner: ROLE, member: ROLE, joining: ROLE },
  'settle_up.cancel': { owner: ROLE, member: ROLE, joining: ROLE },
};

/**
 * What a creator's own Claude Code may never do (#26), however far the agents' allowlist grows:
 * change or end the project, see or change who can reach its page, write the kit's template
 * (#52) or its roles, decide on an application (#96), put its person on the page or take them off
 * it, manage members or invitations, negotiate terms, lift a review, withdraw a delivery or say
 * how deliveries are approved (#33), approve a delivery or ask for changes to it (#34), or ask
 * for reviews of one or escalate it (#35), reconcile the ledger with Stripe (#39), which can
 * record income, draft or launch a campaign (#97), or ask for, decide on or even read a request
 * to cancel the project (#99), or answer, approve or cancel a shared cost (#42), or show its
 * receipt (#44): it may propose one, which waits for its person's approval by hand (#45). Nor may
 * it propose, approve or decline a payout (#40), write an offer, put it on sale or take it off
 * (#38), or declare, pay in or cancel a settle-up (#100). Making agent tokens is no project
 * action: the token service refuses agents itself.
 */
const PERSON_ONLY: readonly Action[] = [
  'project.update',
  'project.delete',
  'project.activate',
  'project.complete',
  'project.leave',
  'page.read',
  'page.open',
  'page.close',
  'kit.manage',
  'role.manage',
  'application.decide',
  'member.manage',
  'member.show',
  'member.hide',
  'invite.create',
  'invite.suggest',
  'terms.propose',
  'terms.respond',
  'terms.withdraw',
  // Agents propose tasks (#29); making one, and so accepting a proposal, is for people.
  'task.create',
  'task.waive_review',
  'submission.withdraw',
  'submission.review',
  'submission.request_agent_review',
  'submission.escalate',
  'review_policy.update',
  'money.reconcile',
  'campaign.edit',
  'campaign.launch',
  'campaign.cancel',
  'cancel_request.read',
  'cancel_request.create',
  'cancel_request.decide',
  'cancel_request.withdraw',
  'cost.respond',
  'cost.cancel',
  'cost.receipt',
  'payout.propose',
  'payout.respond',
  'offer.edit',
  'offer.activate',
  'offer.archive',
  'settle_up.declare',
  'settle_up.pay',
  'settle_up.cancel',
];

/**
 * Actions that still work once a project is done or cancelled (#99): reading it, its work, its
 * page, its applications (#93) and its chat, taking the page out of reach (#90), taking yourself
 * off it (#92), and its money, which can still come in (#39), its campaign (#97), the request
 * that cancelled it, its shared costs (#42), a cost's receipt, which can come after (#44), its
 * payouts, which start once it's done (#40), its offers, which go on sale once it's done (#38):
 * the offer service refuses writing them in a cancelled one, and its settle-ups, since settled-up
 * income keeps coming in (#100): the settle-up service refuses declaring and paying in one in a
 * cancelled project.
 */
const OPEN_WHEN_DONE: readonly Action[] = [
  'project.read',
  'workspace.read',
  'page.read',
  'page.close',
  'application.read',
  'member.hide',
  'chat.mark_read',
  'money.read',
  'money.reconcile',
  'campaign.read',
  'cancel_request.read',
  'cost.read',
  'cost.receipt',
  'payout.read',
  'payout.propose',
  'payout.respond',
  'offer.read',
  'offer.edit',
  'offer.activate',
  'offer.archive',
  'settle_up.read',
  'settle_up.declare',
  'settle_up.pay',
  'settle_up.cancel',
];

describe('the permission policy', () => {
  it('has an expectation for every action', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...ACTIONS].sort());
  });

  describe.each(ROLES)('for an %s in the web app', (role) => {
    it.each(ACTIONS)('decides %s as the table says, in a forming or active project', (action) => {
      for (const status of ['forming', 'active'] as const) {
        expect(decide(action, subject({ role, status }))).toEqual(EXPECTED[action][role]);
      }
    });

    it.each(ACTIONS)('decides %s in a done project', (action) => {
      const expected = EXPECTED[action][role];
      const done = !expected.allowed || OPEN_WHEN_DONE.includes(action) ? expected : DONE;
      expect(decide(action, subject({ role, status: 'done' }))).toEqual(done);
    });

    it.each(ACTIONS)('decides %s in a cancelled project as in a done one (#99)', (action) => {
      const expected = EXPECTED[action][role];
      const cancelled = !expected.allowed || OPEN_WHEN_DONE.includes(action) ? expected : CANCELLED;
      expect(decide(action, subject({ role, status: 'cancelled' }))).toEqual(cancelled);
    });
  });

  it.each(ACTIONS)("refuses an agent %s unless it is on the agents' allowlist", (action) => {
    for (const role of ROLES) {
      for (const status of PROJECT_STATUSES) {
        const decision = decide(action, subject({ via: 'claude_code', role, status }));
        if (AGENT_ALLOWED_ACTIONS.has(action)) {
          expect(decision).toEqual(decide(action, subject({ role, status })));
        } else {
          expect(decision).toEqual(AGENT);
        }
      }
    }
  });

  it('lets agents read, propose and remind of costs, and decide on or pay none (#45)', () => {
    const costs = ACTIONS.filter((action) => action.startsWith('cost.'));
    expect(costs.filter((action) => AGENT_ALLOWED_ACTIONS.has(action))).toEqual([
      'cost.read',
      'cost.propose',
      'cost.remind',
    ]);
    // Approving, countering and declining are `cost.respond`.
    expect(costs.filter((action) => !AGENT_ALLOWED_ACTIONS.has(action))).toEqual([
      'cost.respond',
      'cost.cancel',
      'cost.receipt',
    ]);
  });

  it.each(PERSON_ONLY)('never lets an agent %s, in any role or project', (action) => {
    expect(AGENT_ALLOWED_ACTIONS.has(action)).toBe(false);
    for (const role of ROLES) {
      for (const status of PROJECT_STATUSES) {
        expect(decide(action, subject({ via: 'claude_code', role, status }))).toEqual(AGENT);
      }
    }
  });

  it("lets agents read, work on tasks, propose tasks, add notes, post, keep links, review applicants, keep their kit, hand in work, review teammates' work, read the campaign, read, propose and remind of costs, read the money page, and read offers and settle-ups", () => {
    expect([...AGENT_ALLOWED_ACTIONS]).toEqual([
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
  });

  it('leaves a done project open only to reads, ledger and privacy actions', () => {
    expect([...OPEN_WHEN_DONE_KINDS].sort()).toEqual(['ledger', 'privacy', 'read']);
    const open = ACTIONS.filter((action) => OPEN_WHEN_DONE_KINDS.has(POLICY[action].kind));
    expect(open).toEqual(OPEN_WHEN_DONE);
  });

  describe('an `own` grant', () => {
    const policy: Policy = {
      ...POLICY,
      'project.update': { owner: 'yes', member: 'own', joining: 'no', kind: 'write' },
    };
    const member = subject({ actorId: 'grace', role: 'member' });

    it('allows the action only on what the actor created or is assigned to', () => {
      const decideOn = (resource?: { createdBy: string; assigneeIds?: string[] }) =>
        decide('project.update', member, resource, policy);
      expect(decideOn({ createdBy: 'grace' })).toEqual(ALLOWED);
      expect(decideOn({ createdBy: 'ada', assigneeIds: ['linus', 'grace'] })).toEqual(ALLOWED);
      expect(decideOn({ createdBy: 'ada', assigneeIds: ['linus'] })).toEqual(ROLE);
      expect(decideOn({ createdBy: 'ada' })).toEqual(ROLE);
      expect(decideOn()).toEqual(ROLE);
    });

    it('is listed among the actions allowed on the actor’s own items', () => {
      const permissions = permissionsOf(member, policy);
      expect(permissions.ownActions).toEqual([
        'project.update',
        'terms.withdraw',
        'task.update',
        'task.delete',
        'submission.create',
        'submission.withdraw',
        'submission.request_agent_review',
        'submission.escalate',
        'message.edit',
        'message.delete',
        'asset.delete',
        'cancel_request.withdraw',
        'cost.propose',
        'cost.cancel',
        'cost.receipt',
        'settle_up.pay',
        'settle_up.cancel',
      ]);
      expect(permissions.actions).not.toContain('project.update');
    });
  });
});

describe('inWorkspace', () => {
  it('is true for owners and members, not for joining members', () => {
    expect(ROLES.filter(inWorkspace)).toEqual(['owner', 'member']);
  });
});

describe('permissionsOf', () => {
  it('lists what an owner, a member, a joining member and an agent may do', () => {
    // An owner hands in only the work assigned to them (#33), escalates only their own (#35), and
    // edits only their own messages.
    // An owner withdraws only the request to cancel they made (#99), proposes costs only for the
    // tasks they created (#42), shows a receipt only for the costs they buy (#44), and pays in or
    // cancels only the settle-ups they declared (#100).
    const ownersOwn: Action[] = [
      'submission.create',
      'submission.escalate',
      'message.edit',
      'cancel_request.withdraw',
      'cost.propose',
      'cost.receipt',
      'settle_up.pay',
      'settle_up.cancel',
    ];
    expect(permissionsOf(subject())).toEqual({
      actions: ACTIONS.filter((action) => !ownersOwn.includes(action)),
      ownActions: ownersOwn,
    });
    expect(permissionsOf(subject({ role: 'member' }))).toEqual({
      actions: [
        'project.read',
        'workspace.read',
        'project.leave',
        'kit.edit',
        'member.show',
        'member.hide',
        'invite.suggest',
        'terms.propose',
        'terms.respond',
        'task.create',
        'submission.agent_review',
        'task.propose',
        'note.add',
        'message.post',
        'chat.mark_read',
        'asset.add',
        'money.read',
        'campaign.read',
        'cancel_request.read',
        'cancel_request.decide',
        'cost.read',
        'cost.respond',
        'cost.remind',
        'payout.read',
        'payout.respond',
        'offer.read',
        'settle_up.read',
        'settle_up.declare',
      ],
      ownActions: [
        'terms.withdraw',
        'task.update',
        'task.delete',
        'submission.create',
        'submission.withdraw',
        'submission.request_agent_review',
        'submission.escalate',
        'message.edit',
        'message.delete',
        'asset.delete',
        'cancel_request.withdraw',
        'cost.propose',
        'cost.cancel',
        'cost.receipt',
        'settle_up.pay',
        'settle_up.cancel',
      ],
    });
    // The project, its roles, members and terms, and nothing of the work (#94).
    expect(permissionsOf(subject({ role: 'joining' }))).toEqual({
      actions: [
        'project.read',
        'project.leave',
        'kit.edit',
        'member.hide',
        'terms.propose',
        'terms.respond',
      ],
      ownActions: ['terms.withdraw'],
    });
    // An owner's agent also reviews applicants (#96), everyone's keeps their kit (#52), and reads
    // the campaign (#97), the offers (#38) and the settle-ups (#100).
    expect(permissionsOf(subject({ via: 'claude_code' }))).toEqual({
      actions: [
        'project.read',
        'workspace.read',
        'kit.edit',
        'application.read',
        'application.note',
        'task.update',
        'submission.agent_review',
        'task.propose',
        'note.add',
        'message.post',
        'asset.add',
        'money.read',
        'campaign.read',
        'cost.read',
        'cost.remind',
        'offer.read',
        'settle_up.read',
      ],
      // It hands in the work assigned to its person (#33), never withdraws or escalates it, and
      // reviews teammates' work as advice (#35). It proposes costs for its person's own tasks
      // (#45).
      ownActions: ['submission.create', 'cost.propose'],
    });
    // Within the person's role: a member's agent moves only their own tasks.
    expect(permissionsOf(subject({ via: 'claude_code', role: 'member' }))).toEqual({
      actions: [
        'project.read',
        'workspace.read',
        'kit.edit',
        'submission.agent_review',
        'task.propose',
        'note.add',
        'message.post',
        'asset.add',
        'money.read',
        'campaign.read',
        'cost.read',
        'cost.remind',
        'offer.read',
        'settle_up.read',
      ],
      ownActions: ['task.update', 'submission.create', 'cost.propose'],
    });
    // A joining member's agent reads what they read, and keeps their kit.
    expect(permissionsOf(subject({ via: 'claude_code', role: 'joining' }))).toEqual({
      actions: ['project.read', 'kit.edit'],
      ownActions: [],
    });
  });

  it('leaves only reading, taking things off the page, money, the campaign, offers and settle-ups in a done project', () => {
    expect(permissionsOf(subject({ status: 'done' }))).toEqual({
      actions: [
        'project.read',
        'workspace.read',
        'page.read',
        'page.close',
        'application.read',
        'member.hide',
        'chat.mark_read',
        'money.read',
        'money.reconcile',
        'campaign.read',
        'cancel_request.read',
        'cost.read',
        'payout.read',
        'payout.propose',
        'payout.respond',
        // Selling the finished thing (#38).
        'offer.read',
        'offer.edit',
        'offer.activate',
        'offer.archive',
        // Settled-up income keeps coming in (#100).
        'settle_up.read',
        'settle_up.declare',
      ],
      // A buyer still shows what they spent (#44), and a receiver pays in what they declared.
      ownActions: ['cost.receipt', 'settle_up.pay', 'settle_up.cancel'],
    });
  });
});
