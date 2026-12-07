import { describe, expect, it } from 'vitest';
import {
  BRIEF_LIST_LIMIT,
  type BriefSources,
  briefFacts,
  DUE_SOON_DAYS,
  isQuiet,
} from './briefs.js';
import type { TaskProposal } from './task-proposals.js';
import type { Task } from './tasks.js';
import type { TermsProposal } from './terms.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const ALAN = '00000000-0000-7000-8000-00000000000c';
const GONE = '00000000-0000-7000-8000-00000000000d';
const PROJECT = '00000000-0000-7000-8000-0000000000aa';
const DAY = '2026-02-10';
const SINCE = new Date('2026-02-09T08:00:00.000Z');
const AT = new Date('2026-02-01T09:00:00.000Z');

let numbers = 0;
function task(overrides: Partial<Task> = {}): Task {
  numbers += 1;
  return {
    id: `00000000-0000-7000-8000-${String(numbers).padStart(12, '0')}`,
    projectId: PROJECT,
    number: numbers,
    title: `Task ${String(numbers)}`,
    description: null,
    kind: 'work',
    assigneeId: null,
    dueDate: null,
    status: 'todo',
    blockedReason: null,
    doneAt: null,
    priority: 'normal',
    labels: [],
    rank: 'i',
    deliverableKey: null,
    requiresReview: false,
    createdBy: ADA,
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...overrides,
  };
}

function proposal(id: string, overrides: Partial<TaskProposal> = {}): TaskProposal {
  return {
    id,
    projectId: PROJECT,
    title: `Proposal ${id.slice(-2)}`,
    description: null,
    kind: 'work',
    suggestedAssigneeId: null,
    dueDate: null,
    sourceMessageIds: [],
    status: 'pending',
    proposedBy: GRACE,
    via: 'claude_code',
    createdAt: AT,
    decidedBy: null,
    decidedAt: null,
    taskId: null,
    rejectReason: null,
    version: 1,
    ...overrides,
  };
}

function sources(overrides: Partial<BriefSources> = {}): BriefSources {
  return {
    day: DAY,
    since: SINCE,
    tasks: [],
    people: new Map([
      [ADA, 'Ada'],
      [GRACE, 'Grace'],
      [ALAN, 'Alan'],
    ]),
    proposals: [],
    pendingProposals: 0,
    terms: null,
    memberIds: [ADA, GRACE, ALAN],
    ...overrides,
  };
}

const refs = (list: { readonly items: readonly { readonly ref: string }[] }) =>
  list.items.map(({ ref }) => ref);

describe('briefFacts', () => {
  it('sorts the board into what was done, what is moving or stuck and what waits for review', () => {
    const later = new Date(SINCE.getTime() + 60_000);
    const earlier = new Date(SINCE.getTime() - 60_000);
    const doneLate = task({ status: 'done', doneAt: new Date(later.getTime() + 60_000) });
    const doneFirst = task({ status: 'done', doneAt: later, assigneeId: GRACE });
    const doneAtSince = task({ status: 'done', doneAt: SINCE });
    const doneBefore = task({ status: 'done', doneAt: earlier });
    const working = task({ status: 'in_progress', assigneeId: ALAN, dueDate: '2026-02-20' });
    const stuck = task({ status: 'blocked', blockedReason: 'Waiting on the venue' });
    const review = task({ status: 'in_review', assigneeId: GRACE });
    const todo = task();

    const facts = briefFacts(
      sources({
        tasks: [doneLate, review, doneAtSince, todo, stuck, doneFirst, working, doneBefore],
      }),
    );

    // In the order it was done; only after `since`.
    expect(refs(facts.done)).toEqual([doneFirst, doneLate].map(({ number }) => `T-${number}`));
    expect(facts.done.items[0]).toEqual({
      taskId: doneFirst.id,
      ref: `T-${String(doneFirst.number)}`,
      title: doneFirst.title,
      assignee: { userId: GRACE, name: 'Grace' },
      dueDate: null,
    });
    expect(facts.inProgress).toEqual({
      items: [
        {
          taskId: working.id,
          ref: `T-${String(working.number)}`,
          title: working.title,
          assignee: { userId: ALAN, name: 'Alan' },
          dueDate: '2026-02-20',
        },
      ],
      total: 1,
    });
    expect(facts.blocked.items).toEqual([
      expect.objectContaining({ taskId: stuck.id, reason: 'Waiting on the venue' }),
    ]);
    expect(refs(facts.inReview)).toEqual([`T-${String(review.number)}`]);
    expect(facts.since).toBe(SINCE.toISOString());
    expect(facts.day).toBe(DAY);
  });

  it.each([
    ['2026-02-01', 'overdue'],
    ['2026-02-09', 'overdue'],
    ['2026-02-10', 'dueSoon'],
    ['2026-02-12', 'dueSoon'],
    ['2026-02-13', null],
  ] as const)('puts an open task due %s in %s', (dueDate, list) => {
    expect(DUE_SOON_DAYS).toBe(3);
    const facts = briefFacts(sources({ tasks: [task({ dueDate })] }));
    expect([facts.overdue.total, facts.dueSoon.total]).toEqual([
      list === 'overdue' ? 1 : 0,
      list === 'dueSoon' ? 1 : 0,
    ]);
  });

  it('lists what is due soonest first, and never work that is done', () => {
    const late = task({ dueDate: '2026-02-11' });
    const soon = task({ dueDate: '2026-02-10', status: 'in_progress' });
    const sameDay = task({ dueDate: '2026-02-10' });
    const finished = task({ dueDate: '2026-02-10', status: 'done', doneAt: new Date() });
    const missed = task({ dueDate: '2026-02-03', status: 'blocked', blockedReason: 'Music' });
    const facts = briefFacts(sources({ tasks: [late, finished, sameDay, missed, soon] }));
    expect(refs(facts.dueSoon)).toEqual(
      [soon, sameDay, late].map(({ number }) => `T-${String(number)}`),
    );
    expect(refs(facts.overdue)).toEqual([`T-${String(missed.number)}`]);
  });

  it(`names at most ${String(BRIEF_LIST_LIMIT)} items in a list and counts the rest`, () => {
    const working = Array.from({ length: BRIEF_LIST_LIMIT + 2 }, () =>
      task({ status: 'in_progress' }),
    );
    const facts = briefFacts(sources({ tasks: [...working].reverse() }));
    expect(facts.inProgress.total).toBe(BRIEF_LIST_LIMIT + 2);
    expect(refs(facts.inProgress)).toEqual(
      working.slice(0, BRIEF_LIST_LIMIT).map(({ number }) => `T-${String(number)}`),
    );
  });

  it('names nobody it does not know, and nobody for an unassigned task', () => {
    const facts = briefFacts(
      sources({ tasks: [task({ status: 'in_progress', assigneeId: GONE }), task()] }),
    );
    expect(facts.inProgress.items[0]?.assignee).toBeNull();
  });

  it('lists the pending proposals as given, counted apart', () => {
    const newest = proposal('00000000-0000-7000-8000-0000000000b2', { proposedBy: GONE });
    const older = proposal('00000000-0000-7000-8000-0000000000b1');
    const facts = briefFacts(sources({ proposals: [newest, older], pendingProposals: 9 }));
    expect(facts.proposals).toEqual({
      items: [
        { proposalId: newest.id, title: newest.title, proposedBy: null },
        { proposalId: older.id, title: older.title, proposedBy: { userId: GRACE, name: 'Grace' } },
      ],
      total: 9,
    });
    // A count taken a moment earlier never says fewer than the list names.
    expect(
      briefFacts(sources({ proposals: [newest, older], pendingProposals: 1 })).proposals.total,
    ).toBe(2);
  });

  it('says who has yet to accept the open terms, in the order they joined', () => {
    const terms = {
      version: 3,
      acceptances: [{ userId: GRACE, acceptedAt: AT }],
    } as unknown as TermsProposal;
    expect(briefFacts(sources({ terms })).terms).toEqual({
      version: 3,
      waitingOn: [
        { userId: ADA, name: 'Ada' },
        { userId: ALAN, name: 'Alan' },
      ],
    });
    expect(briefFacts(sources()).terms).toBeNull();
  });

  it('gives the same facts for the same records', () => {
    const records = sources({
      tasks: [task({ status: 'in_progress' }), task({ dueDate: '2026-02-11' })],
    });
    expect(briefFacts(records)).toEqual(briefFacts(records));
  });
});

describe('isQuiet', () => {
  it('is quiet only with nothing done, open, due or waiting', () => {
    expect(isQuiet(briefFacts(sources()))).toBe(true);
    expect(isQuiet(briefFacts(sources({ tasks: [task()] })))).toBe(true);
    expect(isQuiet(briefFacts(sources({ tasks: [task({ status: 'in_progress' })] })))).toBe(false);
    expect(isQuiet(briefFacts(sources({ tasks: [task({ dueDate: DAY })] })))).toBe(false);
    expect(isQuiet(briefFacts(sources({ pendingProposals: 1 })))).toBe(false);
    const terms = { version: 1, acceptances: [] } as unknown as TermsProposal;
    expect(isQuiet(briefFacts(sources({ terms })))).toBe(false);
  });
});
